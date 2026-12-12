import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Normalizes a rendered WAV using FFmpeg EBU R128 loudness standard
 * (-14 LUFS integrated, -1 dBTP true peak) so audio never clips or hurts ears.
 * This is a first pass on the mix; the delivered file gets masterFinalMp4 after its last encode.
 */
export function masterWavLoudness(
  inputWavPath: string,
  outputWavPath: string,
  targetLufs = -14.0
): string {
  const inAbs = path.resolve(inputWavPath);
  const outAbs = path.resolve(outputWavPath);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });

  // Measure input peak/loudness first; if purely silent, copy cleanly without loudnorm blowing up noise floor
  const probe = spawnSync(
    "ffmpeg",
    ["-v", "info", "-i", inAbs, "-af", "volumedetect", "-f", "null", "-"],
    { encoding: "utf-8" }
  );
  const meanMatch = /mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(probe.stderr ?? "");
  const meanDb = meanMatch ? Number.parseFloat(meanMatch[1]!) : -90;
  if (meanDb <= -75) {
    if (inAbs !== outAbs) fs.copyFileSync(inAbs, outAbs);
    return outAbs;
  }

  const tmpOut = `${outAbs}.master.tmp.wav`;
  const proc = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-v",
      "error",
      "-i",
      inAbs,
      "-af",
      `loudnorm=I=${targetLufs.toFixed(1)}:TP=-1:LRA=9`,
      "-ar",
      "48000",
      "-ac",
      "2",
      "-c:a",
      "pcm_s16le",
      tmpOut,
    ],
    { encoding: "utf-8" }
  );
  if (proc.status !== 0 || !fs.existsSync(tmpOut)) {
    throw new Error(`FFmpeg loudness mastering failed: ${proc.stderr}`);
  }
  fs.renameSync(tmpOut, outAbs);
  return outAbs;
}

export interface FinalLoudness {
  lufs: number;
  truePeakDb: number;
  /** Gain passes run (1-3). */
  passes: number;
  /** True when -14 +/- 0.5 LUFS and true peak <= -1 dBTP. */
  ok: boolean;
}

/** Integrated loudness and true peak of a file's audio (ffmpeg ebur128). */
export function measureLoudness(file: string): { lufs: number; truePeakDb: number } {
  const res = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"], {
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const err = res.stderr ?? "";
  const summary = err.slice(err.lastIndexOf("Summary:"));
  const lufs = /I:\s+(-?[\d.]+) LUFS/.exec(summary);
  const tp = /True peak:\s+Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(summary);
  if (res.status !== 0 || !lufs || !tp) throw new Error(`Loudness measure failed for ${file}: ${err.slice(-400)}`);
  return { lufs: Number(lufs[1]), truePeakDb: tp[1] === "-inf" ? -Infinity : Number(tp[1]) };
}

/**
 * Final loudness pass on the delivered MP4, after its last encode (ASM-1, G-12).
 * Measure -> gain -> limiter at 4x oversampling (true peak) -> short fade-out -> AAC 384k,
 * then measure the output and correct the gain (max 3 passes; stops within 0.3 LU, ok within 0.5). Video is copied.
 * Replaces the file in place.
 */
export function masterFinalMp4(mp4Path: string, targetLufs = -14, targetTpDb = -1, audioBitrate = "384k"): FinalLoudness {
  const file = path.resolve(mp4Path);
  const tmp = file.replace(/\.mp4$/i, ".loud.tmp.mp4");
  const durRes = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf-8" });
  const duration = Number((durRes.stdout ?? "").trim());
  const fadeStart = Math.max(0, duration - 0.25);
  // Limiter ceiling 0.75 (-2.5 dBFS) leaves room for the AAC encode, which raises peaks.
  let gain = targetLufs - measureLoudness(file).lufs;
  let out = { lufs: NaN, truePeakDb: NaN };
  let passes = 0;
  for (; passes < 3; ) {
    passes += 1;
    const af =
      `volume=${gain.toFixed(2)}dB,aresample=192000,` +
      "alimiter=limit=0.75:attack=1:release=50:level=disabled,aresample=48000," +
      `afade=t=out:st=${fadeStart.toFixed(3)}:d=0.25`;
    const proc = spawnSync(
      "ffmpeg",
      ["-y", "-v", "error", "-i", file, "-af", af, "-c:v", "copy", "-c:a", "aac", "-b:a", audioBitrate, "-ar", "48000", "-movflags", "+faststart", tmp],
      { encoding: "utf-8" }
    );
    if (proc.status !== 0) throw new Error(`Final loudness pass failed: ${proc.stderr}`);
    out = measureLoudness(tmp);
    if (Math.abs(out.lufs - targetLufs) <= 0.3) break;
    gain += targetLufs - out.lufs;
  }
  fs.renameSync(tmp, file);
  return { ...out, passes, ok: Math.abs(out.lufs - targetLufs) <= 0.5 && out.truePeakDb <= targetTpDb };
}
