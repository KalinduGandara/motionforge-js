import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Canvas } from "skia-canvas";
import { registerBundledFonts } from "./fonts.js";

import { masterWavLoudness } from "../audio/mastering.js";
import { mixEventsOffline, type MixStats } from "../audio/offline-mixer.js";
import { drawChannelFrame } from "./channel-theme.js";
import { bt709ScaleFilter, DELIVERY, deliveryVideoArgs } from "./encode-presets.js";
import { FixedClock } from "../core/clock.js";
import { getFrameworkVersion } from "../core/framework-version.js";
import type { RenderConfig } from "../core/config.js";
import { SeededRNG } from "../core/rng.js";
import type { FrameMetricSample, SceneTelemetry, ScheduledAudioEvent } from "../core/telemetry.js";
import { UnifiedCanvasContext } from "../render/renderer.js";
import type { MotionScene, SceneContext } from "../scenes/types.js";

export interface ExportSimulationResult {
  videoPath: string;
  wavPath: string | null;
  telemetryPath: string;
  telemetry: SceneTelemetry;
}

/**
 * Runs deterministic simulation + Skia MSAA rendering -> FFmpeg H.264 video,
 * mixes & masters studio -14 LUFS WAV audio, muxes them cleanly, and emits `telemetry.json`.
 */
export async function exportSimulation(
  scene: MotionScene,
  config: RenderConfig,
  outVideoPath: string,
  opts?: {
    onProgress?: (simTime: number, totalEst: number, fillRatio: number) => void;
  }
): Promise<ExportSimulationResult> {
  const outAbs = path.resolve(outVideoPath);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  const rawVideoOnly = outAbs.replace(/\.mp4$/i, ".video_tmp.mp4");
  const rawWavPath = outAbs.replace(/\.mp4$/i, ".raw.wav");
  const masterWavPath = outAbs.replace(/\.mp4$/i, ".master.wav");

  const ss = config.supersample;
  const renderW = Math.round(config.width * ss);
  const renderH = Math.round(config.height * ss);
  const isPortrait = config.height >= config.width;
  const viewWidth = isPortrait ? 1080 : 1920;
  const viewHeight = isPortrait ? 1920 : 1080;

  registerBundledFonts();
  const canvas = new Canvas(renderW, renderH, { gpu: true });
  const rawCtx = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
  const gfx = new UnifiedCanvasContext(renderW, renderH, rawCtx);
  const rawOpts = config.msaa > 0 ? ({ msaa: config.msaa } as const) : undefined;

  const rng = new SeededRNG(config.seed);
  const clock = new FixedClock(config.tickRate, config.fps);
  const audioEvents: ScheduledAudioEvent[] = [];

  const ctx: SceneContext = {
    config,
    rng,
    viewWidth,
    viewHeight,
    emitAudio: (ev) => {
      audioEvents.push(ev);
    },
  };

  await scene.setup(ctx);

  const ffmpegArgs: string[] = [
    "-y",
    "-v",
    "error",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgba",
    "-s",
    `${renderW}x${renderH}`,
    "-r",
    String(config.fps),
    "-i",
    "pipe:0",
  ];

  // Downscale when supersampled, and convert RGB to BT.709 limited-range YUV (REN-1).
  ffmpegArgs.push("-vf", bt709ScaleFilter(config.width, config.height));

  ffmpegArgs.push(
    ...deliveryVideoArgs(config.fps),
    "-movflags",
    "+faststart",
    rawVideoOnly
  );

  const ff = spawn("ffmpeg", ffmpegArgs, { stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  ff.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  // --- T-07 bake-off only (branch bakeoff-t07, never merged) ---
  // MF_LOSSLESS_OUT=<file.mkv>: also write every output frame losslessly (FFV1, RGB) at render size.
  // MF_SUBFRAMES=1: each output frame is the mean of all sim ticks in its window (ticksPerFrame draws).
  const losslessOut = process.env.MF_LOSSLESS_OUT;
  const subframes = process.env.MF_SUBFRAMES === "1" && clock.ticksPerFrame > 1;
  const ffLossless = losslessOut
    ? spawn("ffmpeg", ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${renderW}x${renderH}`,
        "-r", String(config.fps), "-i", "pipe:0", "-c:v", "ffv1", "-level", "3", "-pix_fmt", "bgr0", losslessOut],
        { stdio: ["pipe", "ignore", "inherit"] })
    : null;
  const acc = subframes ? new Float32Array(renderW * renderH * 4) : null;
  let accCount = 0;
  const accumulate = (buf: Buffer) => {
    if (!acc) return;
    for (let i = 0; i < buf.length; i++) acc[i] += buf[i];
    accCount += 1;
  };
  const takeMean = (): Buffer => {
    const out = Buffer.alloc(acc!.length);
    for (let i = 0; i < acc!.length; i++) out[i] = Math.round(acc![i] / accCount);
    acc!.fill(0);
    accCount = 0;
    return out;
  };
  const writeLossless = async (buf: Buffer): Promise<void> => {
    if (!ffLossless) return;
    if (!ffLossless.stdin!.write(buf)) {
      await new Promise<void>((resolve) => ffLossless.stdin!.once("drain", resolve));
    }
  };
  // --- end T-07 ---

  const drawFrame = (time: number) => {
    scene.draw(gfx, time);
    if (isPortrait) drawChannelFrame(gfx, scene);
  };

  const loopPeriod = scene.loopPeriodSec
    ? Math.min(config.maxDurationSec, Number(config.sceneParams.periodSec ?? scene.loopPeriodSec))
    : null;
  const maxTicks = loopPeriod === null
    ? Math.ceil(config.maxDurationSec * config.tickRate)
    : Math.ceil(loopPeriod * config.tickRate) - 1;
  const perFrameMetrics: FrameMetricSample[] = [];
  let climaxTimeSec: number | null = null;
  let holdTicksRemaining = -1;
  let peakFillRatio = 0;
  let peakCount = 0;
  let totalFrames = 0;
  let lastMetricLabel = "";
  let prevRecordedLabel = "";

  const writeFrameToPipe = async (buf: Buffer): Promise<void> => {
    await writeLossless(buf);
    if (!ff.stdin.write(buf)) {
      await new Promise<void>((resolve) => {
        ff.stdin.once("drain", resolve);
      });
    }
  };

  try {
    // Frame 0
    if (clock.isFrameDue()) {
      const { simTime } = clock.consumeFrame();
      drawFrame(simTime);
      await writeFrameToPipe(canvas.toBufferSync("raw", rawOpts));
      totalFrames += 1;
      const snap = scene.getSnapshot();
      perFrameMetrics.push({
        timeSec: Number(simTime.toFixed(3)),
        fillRatio: Number(snap.fillRatio.toFixed(4)),
        count: snap.count,
        label: snap.metricLabel,
      });
      peakFillRatio = Math.max(peakFillRatio, snap.fillRatio);
      peakCount = Math.max(peakCount, snap.count);
      lastMetricLabel = snap.metricLabel;
      prevRecordedLabel = snap.metricLabel;
    }

    for (let t = 0; t < maxTicks; t++) {
      clock.advanceTick();
      scene.step(clock.dt, clock.time);
      if (subframes) {
        drawFrame(clock.time);
        accumulate(canvas.toBufferSync("raw", rawOpts));
      }

      if (clock.isFrameDue()) {
        const { frameIndex, simTime } = clock.consumeFrame();
        if (subframes) {
          await writeFrameToPipe(takeMean());
        } else {
          drawFrame(simTime);
          await writeFrameToPipe(canvas.toBufferSync("raw", rawOpts));
        }
        totalFrames += 1;

        const snap = scene.getSnapshot();
        peakFillRatio = Math.max(peakFillRatio, snap.fillRatio);
        peakCount = Math.max(peakCount, snap.count);
        lastMetricLabel = snap.metricLabel;

        if (
          frameIndex % 6 === 0 ||
          snap.metricLabel !== prevRecordedLabel ||
          snap.climaxReached ||
          snap.isComplete
        ) {
          perFrameMetrics.push({
            timeSec: Number(simTime.toFixed(3)),
            fillRatio: Number(snap.fillRatio.toFixed(4)),
            count: snap.count,
            label: snap.metricLabel,
          });
          prevRecordedLabel = snap.metricLabel;
        }

        if ((snap.climaxReached || snap.isComplete) && climaxTimeSec === null) {
          climaxTimeSec = simTime;
          holdTicksRemaining = Math.round(config.postClimaxHoldSec * config.tickRate);
        }

        if (frameIndex % 60 === 0 && opts?.onProgress) {
          opts.onProgress(simTime, config.maxDurationSec, snap.fillRatio);
        }
      }

      if (holdTicksRemaining >= 0) {
        holdTicksRemaining -= 1;
        if (holdTicksRemaining <= 0) {
          break;
        }
      }
    }

    ff.stdin.end();
    if (ffLossless) {
      ffLossless.stdin!.end();
      const code = await new Promise<number>((resolve) => ffLossless.on("close", (c) => resolve(c ?? 1)));
      if (code !== 0) throw new Error(`lossless side output failed (code=${code})`);
    }
    const exitCode = await new Promise<number>((resolve, reject) => {
      ff.on("error", reject);
      ff.on("close", (code) => resolve(code ?? 1));
    });

    if (exitCode !== 0) {
      throw new Error(`FFmpeg video export failed (code=${exitCode}): ${stderr.trim()}`);
    }
  } finally {
    scene.dispose?.();
  }

  const actualDurationSec = Number((totalFrames / config.fps).toFixed(3));
  const resolvedClimax = climaxTimeSec !== null ? Number(climaxTimeSec.toFixed(3)) : null;
  const trimEndSec =
    resolvedClimax !== null ? Number(Math.max(0, actualDurationSec - resolvedClimax).toFixed(3)) : 0;

  let finalWav: string | null = null;
  const mixStats: MixStats = { hits: 0, maxIdenticalRun: 0 };
  if (config.audio.enabled) {
    await mixEventsOffline(audioEvents, actualDurationSec, config.audio, rawWavPath, mixStats);
    masterWavLoudness(rawWavPath, masterWavPath, config.audio.targetLufs);
    if (fs.existsSync(rawWavPath)) fs.unlinkSync(rawWavPath);
    finalWav = masterWavPath;

    // Mux mastered stereo WAV + H.264 stream cleanly
    const muxProc = spawn(
      "ffmpeg",
      [
        "-y",
        "-v",
        "error",
        "-i",
        rawVideoOnly,
        "-i",
        masterWavPath,
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        DELIVERY.audioBitrate,
        "-ar",
        "48000",
        "-ac",
        "2",
        "-shortest",
        "-movflags",
        "+faststart",
        outAbs,
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
    let muxErr = "";
    muxProc.stderr.on("data", (c: Buffer) => {
      muxErr += c.toString();
    });
    const muxCode = await new Promise<number>((resolve) => muxProc.on("close", (c) => resolve(c ?? 1)));
    if (muxCode !== 0) {
      throw new Error(`FFmpeg audio mux failed: ${muxErr.trim()}`);
    }
    if (fs.existsSync(rawVideoOnly)) fs.unlinkSync(rawVideoOnly);
  } else {
    fs.renameSync(rawVideoOnly, outAbs);
  }

  const telemetry: SceneTelemetry = {
    framework: getFrameworkVersion(),
    channelFrame: isPortrait,
    sceneId: scene.id,
    ...(Object.keys(config.sceneParams).length > 0 ? { sceneParams: config.sceneParams } : {}),
    title: scene.title,
    accentColor: scene.accentColor,
    seed: config.seed,
    width: config.width,
    height: config.height,
    fps: config.fps,
    totalFrames,
    actualDurationSec,
    climaxTimeSec: resolvedClimax,
    trimEndSec,
    peakFillRatio: Number(peakFillRatio.toFixed(4)),
    peakCount,
    heroBeforeTimeSec: Number(Math.min(0.6, actualDurationSec * 0.1).toFixed(3)),
    heroAfterTimeSec: Number(
      (resolvedClimax !== null ? Math.min(actualDurationSec - 0.1, resolvedClimax) : actualDurationSec * 0.85).toFixed(3)
    ),
    metricLabel: lastMetricLabel,
    perFrameMetrics,
    audioEvents,
    audioStats: config.audio.enabled ? mixStats : undefined,
  };

  const telemetryPath = outAbs.replace(/\.mp4$/i, ".telemetry.json");
  fs.writeFileSync(telemetryPath, JSON.stringify(telemetry, null, 2) + "\n", "utf-8");

  return {
    videoPath: outAbs,
    wavPath: finalWav,
    telemetryPath,
    telemetry,
  };
}
