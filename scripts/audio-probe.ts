/**
 * Audio probe (ASM-1): prints one JSON line per input file (MP4 or WAV).
 *   npx tsx scripts/audio-probe.ts <file> [<file> ...]
 * Fields:
 *   lufs, truePeakDb, lra     EBU R128 integrated loudness, true peak (dBTP) and loudness range (ffmpeg ebur128)
 *   above8kDb                 loudness of the part above 8 kHz minus full loudness (dB; more negative = duller)
 *   monoDropDb                loudness of the mono downmix minus stereo loudness (dB; near 0 is good)
 *   clippedSamples            samples at or above 0.999 full scale
 *   audioCodec, audioKbps     from ffprobe (null for WAV)
 *   maxIdenticalRun           longest run of identical hits, from `audioStats` in the telemetry file next
 *                             to the input (null when there is none; older renders have none)
 * Targets (plan): lufs -14 +/- 1, truePeakDb <= -1, maxIdenticalRun < 3.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function ffmpegStderr(args: string[]): string {
  const res = spawnSync("ffmpeg", ["-hide_banner", "-nostats", ...args], { encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 });
  if (res.status !== 0) throw new Error(`ffmpeg failed: ${res.stderr?.slice(-500)}`);
  return res.stderr;
}

function ebur128(file: string, preFilter?: string): { lufs: number; truePeakDb: number; lra: number } {
  const af = `${preFilter ? preFilter + "," : ""}ebur128=peak=true`;
  const err = ffmpegStderr(["-i", file, "-vn", "-af", af, "-f", "null", "-"]);
  const summary = err.slice(err.lastIndexOf("Summary:"));
  const num = (re: RegExp): number => {
    const m = re.exec(summary);
    return m ? (m[1] === "-inf" ? -Infinity : Number(m[1])) : NaN;
  };
  return {
    lufs: num(/I:\s+(-?[\d.]+|-inf) LUFS/),
    lra: num(/LRA:\s+(-?[\d.]+) LU/),
    truePeakDb: num(/True peak:\s+Peak:\s+(-?[\d.]+|-inf) dBFS/),
  };
}

/** Samples at full scale (>= -0.01 dBFS): the count of samples at the peak level, when the peak is at full scale. */
function clippedSamples(file: string): number {
  const err = ffmpegStderr(["-i", file, "-vn", "-af", "astats=measure_perchannel=none", "-f", "null", "-"]);
  const overall = err.slice(err.lastIndexOf("Overall"));
  const peak = /Peak level dB:\s+(-?[\d.]+|-inf)/.exec(overall);
  const count = /\] Peak count:\s+([\d.]+)/.exec(overall);
  if (!peak || !count) return NaN;
  return peak[1] !== "-inf" && Number(peak[1]) >= -0.01 ? Number(count[1]) : 0;
}

function audioStream(file: string): { codec: string | null; kbps: number | null } {
  const res = spawnSync("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name,bit_rate", "-of", "json", file], { encoding: "utf-8" });
  const s = JSON.parse(res.stdout || "{}").streams?.[0];
  if (!s || s.codec_name?.startsWith("pcm")) return { codec: s?.codec_name ?? null, kbps: null };
  return { codec: s.codec_name, kbps: s.bit_rate ? Math.round(Number(s.bit_rate) / 1000) : null };
}

function maxIdenticalRun(file: string): number | null {
  const base = file.replace(/(\.master)?\.(mp4|wav)$/i, "");
  for (const cand of [`${base}.telemetry.json`, `${base}.raw.telemetry.json`]) {
    if (fs.existsSync(cand)) {
      const t = JSON.parse(fs.readFileSync(cand, "utf-8"));
      return typeof t.audioStats?.maxIdenticalRun === "number" ? t.audioStats.maxIdenticalRun : null;
    }
  }
  return null;
}

const round = (x: number, d = 1): number | null => (Number.isFinite(x) ? Number(x.toFixed(d)) : null);

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("usage: npx tsx scripts/audio-probe.ts <file> [<file> ...]");
  process.exit(2);
}
for (const file of files) {
  const full = ebur128(file);
  const high = ebur128(file, "highpass=f=8000:poles=2,highpass=f=8000:poles=2");
  const mono = ebur128(file, "pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1");
  const stream = audioStream(file);
  console.log(
    JSON.stringify({
      file: path.relative(process.cwd(), file) || file,
      lufs: round(full.lufs),
      truePeakDb: round(full.truePeakDb),
      lra: round(full.lra),
      above8kDb: round(high.lufs - full.lufs),
      monoDropDb: round(mono.lufs - full.lufs),
      clippedSamples: clippedSamples(file),
      audioCodec: stream.codec,
      audioKbps: stream.kbps,
      maxIdenticalRun: maxIdenticalRun(file),
    })
  );
}
