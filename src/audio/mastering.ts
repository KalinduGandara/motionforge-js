import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Normalizes a rendered WAV using FFmpeg EBU R128 loudness standard
 * (-14 LUFS integrated, -1.5 dBTP true peak) so audio never clips or hurts ears.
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
      `loudnorm=I=${targetLufs.toFixed(1)}:TP=-1.5:LRA=9`,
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
