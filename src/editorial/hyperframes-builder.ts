import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import type { SceneTelemetry } from "../core/telemetry.js";
import { deliveryHyperFramesArgs } from "../render/encode-presets.js";

const MOTIONFORGE_JS_ROOT = path.resolve(import.meta.dirname, "../..");
const LOCAL_HYPERFRAMES_CLI = path.join(
  MOTIONFORGE_JS_ROOT,
  "node_modules/hyperframes/bin/hyperframes.mjs"
);
const DEFAULT_HYPERFRAMES_CLI = fs.existsSync(LOCAL_HYPERFRAMES_CLI)
  ? LOCAL_HYPERFRAMES_CLI
  : path.resolve(
      MOTIONFORGE_JS_ROOT,
      "../trivia_question/.agents/skills/hyperframes/scripts/plugin-cli.mjs"
    );

export interface EditorialChapterInput {
  id: string;
  title: string;
  hook: string;
  videoPath: string;
  wavPath: string | null;
  telemetry: SceneTelemetry;
}

export interface HyperFramesBuildResult {
  compositionDir: string;
  outputVideoPath: string;
  totalDurationSec: number;
  chapterTimestamps: Array<{ index: number; title: string; timestamp: string; startSec: number }>;
  checkReport: Record<string, unknown>;
}

function escapeHtml(str: string): string {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function safeJson(obj: unknown): string {
  return JSON.stringify(obj).replaceAll("<", "\\u003c");
}

function fmtTimestamp(sec: number): string {
  const total = Math.max(0, Math.round(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function buildAndRenderHyperFrames(opts: {
  compositionDir: string;
  outputVideoPath: string;
  chapters: EditorialChapterInput[];
  aspect: "16:9" | "9:16";
  fps?: number;
  transitionSec?: number;
  audioCrossfadeSec?: number;
  outroSec?: number;
  outroTransitionSec?: number;
  quality?: "draft" | "looks" | "final";
  hyperframesCliPath?: string;
}): HyperFramesBuildResult {
  const compDir = path.resolve(opts.compositionDir);
  const outMp4 = path.resolve(opts.outputVideoPath);
  const fps = opts.fps ?? 60;
  const width = opts.aspect === "16:9" ? 1920 : 1080;
  const height = opts.aspect === "16:9" ? 1080 : 1920;
  const trans = opts.chapters.length > 1 ? (opts.transitionSec ?? 0.3) : 0;
  const fade = opts.audioCrossfadeSec ?? 0.15;
  const outroSec = opts.outroSec ?? 2.4;
  const outroTrans = outroSec > 0 ? (opts.outroTransitionSec ?? 0.35) : 0;
  const hasOutro = outroSec > 0;
  const hfCli = opts.hyperframesCliPath ?? DEFAULT_HYPERFRAMES_CLI;

  if (!fs.existsSync(hfCli)) {
    throw new Error(`HyperFrames CLI not found at ${hfCli}`);
  }

  // Prepare clean HyperFrames workspace
  fs.rmSync(compDir, { recursive: true, force: true });
  const subDir = path.join(compDir, "compositions");
  const stylesDir = path.join(compDir, "styles");
  const engineDir = path.join(compDir, "engine");
  const assetsDir = path.join(compDir, "assets");
  for (const d of [subDir, stylesDir, engineDir, assetsDir]) {
    fs.mkdirSync(d, { recursive: true });
  }

  // Copy theme stylesheet, runtime JS, and transition whoosh SFX
  fs.copyFileSync(
    path.join(MOTIONFORGE_JS_ROOT, "src/editorial/themes/kinetic-atelier.css"),
    path.join(stylesDir, "kinetic-atelier.css")
  );
  fs.copyFileSync(
    path.join(MOTIONFORGE_JS_ROOT, "src/editorial/engine/atelier-runtime.js"),
    path.join(engineDir, "atelier-runtime.js")
  );
  const localGsap = path.join(MOTIONFORGE_JS_ROOT, "node_modules/gsap/dist/gsap.min.js");
  if (fs.existsSync(localGsap)) {
    fs.copyFileSync(localGsap, path.join(engineDir, "gsap.min.js"));
  }
  const whooshSrc = path.join(MOTIONFORGE_JS_ROOT, "assets/sfx/whoosh-transition.wav");
  const hasWhoosh = fs.existsSync(whooshSrc);
  if (hasWhoosh) {
    fs.copyFileSync(whooshSrc, path.join(assetsDir, "whoosh-transition.wav"));
  }
  const chimeSrc = path.join(MOTIONFORGE_JS_ROOT, "assets/sfx/chime-complete.wav");
  const hasChime = fs.existsSync(chimeSrc);
  if (hasChime) {
    fs.copyFileSync(chimeSrc, path.join(assetsDir, "chime-complete.wav"));
  }

  fs.writeFileSync(
    path.join(compDir, "hyperframes.json"),
    JSON.stringify({ name: "kinetic-loops-atelier", version: "1.0.0", entry: "index.html", skill: "hyperframes" }, null, 2) + "\n",
    "utf-8"
  );

  // Schedule chapters cleanly with overlapping transitionSec (zero dead pauses!)
  let cursor = 0;
  const scheduled: Array<{
    ch: EditorialChapterInput;
    compId: string;
    startSec: number;
    durationSec: number;
    videoRel: string;
    wavRel: string | null;
  }> = [];

  for (let i = 0; i < opts.chapters.length; i++) {
    const ch = opts.chapters[i]!;
    const idxStr = String(i + 1).padStart(2, "0");
    const compId = `ch-${idxStr}-${ch.id}`;
    const vidName = `${compId}.mp4`;
    fs.copyFileSync(ch.videoPath, path.join(assetsDir, vidName));

    let wavRel: string | null = null;
    if (ch.wavPath && fs.existsSync(ch.wavPath)) {
      const wavName = `${compId}.wav`;
      fs.copyFileSync(ch.wavPath, path.join(assetsDir, wavName));
      wavRel = `assets/${wavName}`;
    }

    const dur = ch.telemetry.actualDurationSec;
    const startSec = Number(cursor.toFixed(3));
    scheduled.push({
      ch,
      compId,
      startSec,
      durationSec: dur,
      videoRel: `assets/${vidName}`,
      wavRel,
    });
    cursor += Math.max(0.5, dur - trans);
  }

  const last = scheduled[scheduled.length - 1]!;
  const chaptersEndSec = Number((last.startSec + last.durationSec).toFixed(3));
  const outroStartSec = hasOutro ? Number(Math.max(0, chaptersEndSec - outroTrans).toFixed(3)) : chaptersEndSec;
  const totalDurationSec = hasOutro ? Number((outroStartSec + outroSec).toFixed(3)) : chaptersEndSec;

  // Emit sub-composition <template> files
  for (let i = 0; i < scheduled.length; i++) {
    const item = scheduled[i]!;
    const labelChanges: Array<{ timeSec: number; label: string }> = [];
    const metrics = item.ch.telemetry.perFrameMetrics;
    let lastEmitTime = -1;
    let lastEmitLabel = "";
    for (let mIdx = 0; mIdx < metrics.length; mIdx++) {
      const m = metrics[mIdx]!;
      const lbl = m.label;
      if (!lbl || lbl === lastEmitLabel) continue;
      const isLast = mIdx === metrics.length - 1;
      const isStageJump = !lbl.includes("·") || lbl.startsWith("0 ") || lastEmitLabel.startsWith("0 ");
      if (labelChanges.length === 0 || isLast || isStageJump || m.timeSec - lastEmitTime >= 0.25) {
        labelChanges.push({ timeSec: m.timeSec, label: lbl });
        lastEmitTime = m.timeSec;
        lastEmitLabel = lbl;
      }
    }
    const payload = {
      id: item.compId,
      aspect: opts.aspect,
      title: item.ch.title,
      hook: item.ch.hook,
      accentColor: item.ch.telemetry.accentColor,
      durationSec: item.durationSec,
      transitionSec: trans,
      hasOutro,
      outroTransitionSec: outroTrans,
      chapterIndex: i + 1,
      totalChapters: scheduled.length,
      videoSrc: item.videoRel,
      climaxTimeSec: item.ch.telemetry.climaxTimeSec,
      channelFrame: item.ch.telemetry.channelFrame,
      metricLabel: item.ch.telemetry.metricLabel,
      labelChanges,
      perFrameMetrics: metrics,
    };
    const dataId = `${item.compId}-data`;
    const subHtml = `<!-- Auto-generated by motionforge-js HyperFrames Builder -->
<template>
  <style>
    #root {
      position: absolute;
      inset: 0;
    }
  </style>
  <div
    id="root"
    data-composition-id="${escapeHtml(item.compId)}"
    data-scene-mount="${escapeHtml(item.compId)}"
    data-width="${width}"
    data-height="${height}"
  ></div>
  <script id="${escapeHtml(dataId)}" type="application/json">${safeJson(payload)}</script>
  <script>
    (function () {
      var mountEl = document.querySelector('[data-scene-mount="${escapeHtml(item.compId)}"]');
      var dataEl = document.getElementById("${escapeHtml(dataId)}");
      var payload = JSON.parse(dataEl.textContent);
      var tl = window.KineticAtelier.mountChapter(mountEl, payload);
      window.__timelines = window.__timelines || {};
      window.__timelines["${escapeHtml(item.compId)}"] = tl;
    })();
  </script>
</template>
`;
    fs.writeFileSync(path.join(subDir, `${item.compId}.html`), subHtml, "utf-8");
  }

  // Emit unified Luminous Kinetic Atelier branded outro sub-composition
  const outroCompId = "kl-outro";
  if (hasOutro) {
    const outroPayload = {
      id: outroCompId,
      aspect: opts.aspect,
      accentColor: last.ch.telemetry.accentColor || "#38BDF8",
      durationSec: outroSec,
      transitionSec: outroTrans,
      eyebrow: "SIMULATED IN CODE",
      ctaText: opts.aspect === "9:16" ? "FOLLOW FOR MORE SIMULATIONS" : "SUBSCRIBE FOR MORE SIMULATIONS",
    };
    const outroHtml = `<!-- Auto-generated by motionforge-js HyperFrames Builder (Unified Atelier Outro) -->
<template>
  <style>
    #root {
      position: absolute;
      inset: 0;
    }
  </style>
  <div
    id="root"
    data-composition-id="${outroCompId}"
    data-scene-mount="${outroCompId}"
    data-width="${width}"
    data-height="${height}"
  ></div>
  <script id="${outroCompId}-data" type="application/json">${safeJson(outroPayload)}</script>
  <script>
    (function () {
      var mountEl = document.querySelector('[data-scene-mount="${outroCompId}"]');
      var dataEl = document.getElementById("${outroCompId}-data");
      var payload = JSON.parse(dataEl.textContent);
      var tl = window.KineticAtelier.mountOutro(mountEl, payload);
      window.__timelines = window.__timelines || {};
      window.__timelines["${outroCompId}"] = tl;
    })();
  </script>
</template>
`;
    fs.writeFileSync(path.join(subDir, `${outroCompId}.html`), outroHtml, "utf-8");
  }

  // Build root index.html
  const sceneHostList = scheduled.map(
    (item, idx) => `      <div
        id="${escapeHtml(item.compId)}"
        class="clip"
        data-composition-id="${escapeHtml(item.compId)}"
        data-composition-src="compositions/${escapeHtml(item.compId)}.html"
        data-start="${item.startSec}"
        data-duration="${item.durationSec}"
        data-track-index="1"
        data-track-kind="graphics"
        data-width="${width}"
        data-height="${height}"
        style="z-index: ${idx + 1};"
      ></div>`
  );
  if (hasOutro) {
    sceneHostList.push(`      <div
        id="${outroCompId}"
        class="clip"
        data-composition-id="${outroCompId}"
        data-composition-src="compositions/${outroCompId}.html"
        data-start="${outroStartSec}"
        data-duration="${outroSec}"
        data-track-index="1"
        data-track-kind="graphics"
        data-width="${width}"
        data-height="${height}"
        style="z-index: ${scheduled.length + 1};"
      ></div>`);
  }
  const sceneHosts = sceneHostList.join("\n");

  const audioClips: string[] = [];
  for (let i = 0; i < scheduled.length; i++) {
    const item = scheduled[i]!;
    if (item.wavRel) {
      const fi = i > 0 ? ` data-fade-in="${fade}"` : "";
      const fo =
        i + 1 < scheduled.length
          ? ` data-fade-out="${fade}"`
          : hasOutro
            ? ` data-fade-out="${outroTrans}"`
            : "";
      audioClips.push(
        `      <audio id="aud-${escapeHtml(item.compId)}" class="clip" src="${escapeHtml(item.wavRel)}" data-start="${item.startSec}" data-duration="${item.durationSec}" data-track-index="2" data-volume="0.92"${fi}${fo}></audio>`
      );
    }
    if (i > 0 && hasWhoosh && trans > 0) {
      const wStart = Math.max(0, Number((item.startSec - 0.08).toFixed(3)));
      audioClips.push(
        `      <audio id="sfx-whoosh-${i}" class="clip" src="assets/whoosh-transition.wav" data-start="${wStart}" data-duration="0.36" data-track-index="3" data-volume="0.32"></audio>`
      );
    }
  }
  if (hasOutro) {
    if (hasWhoosh) {
      const wStart = Math.max(0, Number((outroStartSec - 0.06).toFixed(3)));
      audioClips.push(
        `      <audio id="sfx-outro-whoosh" class="clip" src="assets/whoosh-transition.wav" data-start="${wStart}" data-duration="0.36" data-track-index="3" data-volume="0.3"></audio>`
      );
    }
    if (hasChime) {
      const cStart = Number((outroStartSec + 0.14).toFixed(3));
      const cDur = Math.max(0.5, Number((outroSec - 0.2).toFixed(3)));
      audioClips.push(
        `      <audio id="sfx-outro-chime" class="clip" src="assets/chime-complete.wav" data-start="${cStart}" data-duration="${cDur}" data-track-index="4" data-volume="0.36" data-fade-out="0.35"></audio>`
      );
    }
  }

  const rootHtml = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Kinetic Loops — Luminous Kinetic Atelier</title>
    <link rel="stylesheet" href="styles/kinetic-atelier.css" />
    <script src="engine/gsap.min.js"></script>
    <script src="engine/atelier-runtime.js"></script>
  </head>
  <body>
    <div
      id="root"
      data-composition-id="main"
      data-start="0"
      data-duration="${totalDurationSec}"
      data-width="${width}"
      data-height="${height}"
      data-fps="${fps}"
    >
${sceneHosts}
${audioClips.join("\n")}
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["main"] = window.gsap.timeline({ paused: true });
    </script>
  </body>
</html>
`;
  fs.writeFileSync(path.join(compDir, "index.html"), rootHtml, "utf-8");

  // Run HyperFrames static & runtime check first
  const checkProc = spawnSync(
    process.execPath,
    [hfCli, "check", compDir, "--json"],
    { encoding: "utf-8", maxBuffer: 10 * 1024 * 1024 }
  );
  let checkReport: Record<string, unknown> = {};
  try {
    checkReport = JSON.parse(checkProc.stdout || "{}");
  } catch {
    checkReport = { rawStdout: checkProc.stdout, rawStderr: checkProc.stderr };
  }
  if (checkProc.status !== 0) {
    throw new Error(
      `HyperFrames check failed (code=${checkProc.status}):\n${JSON.stringify(checkReport, null, 2)}\n${checkProc.stderr}`
    );
  }

  // Render final MP4 via HyperFrames CLI
  fs.mkdirSync(path.dirname(outMp4), { recursive: true });
  const quality = opts.quality ?? "looks";
  const renderProc = spawnSync(
    process.execPath,
    [hfCli, "render", compDir, "--quality", quality, ...deliveryHyperFramesArgs(), "-o", outMp4],
    { encoding: "utf-8", maxBuffer: 20 * 1024 * 1024 }
  );
  if (renderProc.status !== 0 || !fs.existsSync(outMp4)) {
    throw new Error(
      `HyperFrames render failed (code=${renderProc.status}):\nSTDOUT: ${renderProc.stdout}\nSTDERR: ${renderProc.stderr}`
    );
  }

  const chapterTimestamps = scheduled.map((s, idx) => ({
    index: idx + 1,
    title: s.ch.title,
    timestamp: fmtTimestamp(s.startSec),
    startSec: s.startSec,
  }));

  return {
    compositionDir: compDir,
    outputVideoPath: outMp4,
    totalDurationSec,
    chapterTimestamps,
    checkReport,
  };
}
