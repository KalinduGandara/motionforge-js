/**
 * QA v0 analysis (QUA-2): raw numbers from one MP4, no pass/fail. Thresholds live in checks.ts,
 * so a threshold change never needs a new decode.
 *
 * Three ffmpeg/ffprobe jobs run in parallel:
 *   - ffprobe: stream facts (pixel format, colour tags, range, fps, frame count, duration);
 *   - video: every frame scaled to 1/10 size (108x192 for 1080x1920), full-range gray, piped
 *     raw; one pass gives black/frozen/static stretches, first event, safe-zone activity, flashes;
 *   - audio: ebur128 (integrated loudness, true peak, LRA), and the decoded PCM (48 kHz stereo
 *     float) for clipped samples, silence gaps and the energy share above 8 kHz.
 *
 * The result is cached in <studio>/qa/cache/<sha256>-<safe box>-<ANALYSIS_VERSION>.json.
 *
 * Simplifications (v0, to calibrate in QUA-3 / QUA-6):
 *   - flashes use the luma of the scaled frame as a stand-in for relative luminance (no red-flash
 *     test) and compare frame to frame only;
 *   - silence and the 8 kHz share are measured on (L+R)/2, so out-of-phase stereo can read low;
 *   - the safe-zone check sees changing pixels and pixels unlike the background outside the box;
 *     it cannot tell text from other content.
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { studioDir } from "../cli/doctor.js";
import { MfError } from "../core/errors.js";

export const ANALYSIS_VERSION = "2";

/** Safe box in pixels of a 1080x1920 frame. */
export interface SafeBox {
  frame: [number, number];
  x: [number, number];
  y: [number, number];
}

export const DEFAULT_SAFE_BOX: SafeBox = { frame: [1080, 1920], x: [120, 960], y: [270, 1250] };

/** Pixel thresholds on the 0-255 full-range gray of the scaled frame. */
export const PX = {
  black: 16, // a pixel at or below this is black
  blackShare: 0.98, // a frame is black when this share of pixels is black
  frozen: 2, // max abs diff at or below this = same frame (encoder noise allowed)
  change: 8, // a pixel "changed" when it moved more than this
  safeChange: 16, // stronger change for the safe-zone motion count
  background: 24, // a pixel is "not background" when this far from the frame's most common value
} as const;

/** Fewer changed pixels than this (on the scaled frame) count as "no visible change" (noise, dither). */
const MIN_CHANGED = 2;

export interface ProbeFacts {
  width: number;
  height: number;
  pix_fmt: string | null;
  color_range: string | null;
  color_primaries: string | null;
  color_transfer: string | null;
  color_space: string | null;
  fps: number | null;
  nb_frames: number | null;
  duration_s: number | null;
  has_audio: boolean;
}

export interface VideoStats {
  frames: number;
  scaled: [number, number];
  longest_black_s: number;
  longest_frozen_s: number;
  longest_static_s: number;
  first_event_s: number | null;
  /** Share of strongly changed pixels that lie outside the safe box (0-1); null if no box fits. */
  safe_motion_outside: number | null;
  /** 95th percentile over sampled frames of the share of the outside area that is not background. */
  safe_content_outside_p95: number | null;
  /** Most flashes (pairs of opposing transitions) in any 1 s window. */
  max_flashes_per_s: number;
}

export interface AudioStats {
  lufs_i: number | null;
  true_peak_dbtp: number | null;
  lra_lu: number | null;
  clipped_samples: number;
  longest_silence_s: number;
  /** 10*log10(energy above 8 kHz / all energy), dB; null for digital silence. */
  hf_share_db: number | null;
}

export interface Analysis {
  version: string;
  file: string;
  sha256: string;
  probe: ProbeFacts;
  video: VideoStats;
  audio: AudioStats | null;
  seconds: number;
}

function run(cmd: string, args: string[], onStdout?: (b: Buffer) => void): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (onStdout ? onStdout(d) : (stdout += d.toString("utf8"))));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    child.on("error", (err: NodeJS.ErrnoException) =>
      reject(
        err.code === "ENOENT"
          ? new MfError("E_TOOL_MISSING", `${cmd} is not found`, `install ${cmd} and put it on PATH`)
          : new MfError("E_TOOL_FAILED", `${cmd}: ${err.message}`, "check that the program can run")
      )
    );
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function fail(cmd: string, file: string, stderr: string): never {
  throw new MfError("E_TOOL_FAILED", `${cmd} failed on ${file}: ${stderr.trim().split("\n").slice(-2).join(" ")}`, "check that the file is a complete MP4 (play it)");
}

export async function sha256File(file: string): Promise<string> {
  const h = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) h.update(chunk as Buffer);
  return h.digest("hex");
}

function num(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
}

function rate(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const [a, b] = v.split("/").map(Number);
  return a && b ? a / b : null;
}

const tag = (v: unknown) => (typeof v === "string" && v !== "unknown" ? v : null);

export async function probe(file: string): Promise<ProbeFacts> {
  const r = await run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file]);
  if (r.code !== 0) fail("ffprobe", file, r.stderr);
  const j = JSON.parse(r.stdout) as { streams?: Record<string, unknown>[]; format?: Record<string, unknown> };
  const v = j.streams?.find((s) => s.codec_type === "video");
  if (!v) throw new MfError("E_TOOL_FAILED", `${file} has no video stream`, "give an MP4 with a video stream");
  // ffmpeg decodes with the rotation applied, so a 90/270 degree file is seen with width and height swapped
  const sideRot = (v.side_data_list as { rotation?: unknown }[] | undefined)?.find((d) => d.rotation !== undefined)?.rotation;
  const rot = Math.abs(num(sideRot) ?? num((v.tags as Record<string, unknown> | undefined)?.rotate) ?? 0) % 180;
  const [cw, ch] = [Number(v.width), Number(v.height)];
  return {
    width: rot === 90 ? ch : cw,
    height: rot === 90 ? cw : ch,
    pix_fmt: tag(v.pix_fmt),
    color_range: tag(v.color_range),
    color_primaries: tag(v.color_primaries),
    color_transfer: tag(v.color_transfer),
    color_space: tag(v.color_space),
    fps: rate(v.avg_frame_rate) ?? rate(v.r_frame_rate),
    nb_frames: num(v.nb_frames),
    duration_s: num(v.duration) ?? num(j.format?.duration),
    has_audio: !!j.streams?.some((s) => s.codec_type === "audio"),
  };
}

/** sRGB-style linearisation of 8-bit gray: relative luminance stand-in for the flash test. */
const LIN = Float64Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

function boxInScaled(box: SafeBox, w: number, h: number, p: ProbeFacts) {
  // The box is for a 9:16 frame; on other shapes there is no box to check.
  const aspect = p.width / p.height;
  const boxAspect = box.frame[0] / box.frame[1];
  if (Math.abs(aspect - boxAspect) > 0.01) return null;
  return {
    x0: Math.floor((box.x[0] / box.frame[0]) * w),
    x1: Math.ceil((box.x[1] / box.frame[0]) * w),
    y0: Math.floor((box.y[0] / box.frame[1]) * h),
    y1: Math.ceil((box.y[1] / box.frame[1]) * h),
  };
}

export async function videoStats(file: string, p: ProbeFacts, box: SafeBox): Promise<VideoStats> {
  const w = Math.max(2, Math.round(p.width / 10 / 2) * 2);
  const h = Math.max(2, Math.round(p.height / 10 / 2) * 2);
  const n = w * h;
  const fps = p.fps ?? 60;
  const b = boxInScaled(box, w, h, p);
  const inside = new Uint8Array(n);
  let outsideArea = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const isIn = b ? x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1 : true;
      inside[y * w + x] = isIn ? 1 : 0;
      if (!isIn) outsideArea++;
    }
  const sampleEvery = Math.max(1, Math.round(fps / 2));
  const flashArea = 0.111; // WCAG: 341x256 of 1024x768

  let frames = 0;
  let prev: Uint8Array | null = null;
  let first: Uint8Array | null = null;
  let firstEvent: number | null = null;
  let runBlack = 0, bestBlack = 0, runFrozen = 0, bestFrozen = 0, runStatic = 0, bestStatic = 0;
  let motionIn = 0, motionOut = 0;
  const contentShares: number[] = [];
  const transitions: number[] = []; // frame index of each counted transition
  let lastDir = 0;
  let pending: Buffer = Buffer.alloc(0);

  const onFrame = (f: Uint8Array) => {
    const i = frames++;
    let black = 0;
    for (let k = 0; k < n; k++) if (f[k]! <= PX.black) black++;
    if (black / n >= PX.blackShare) bestBlack = Math.max(bestBlack, ++runBlack);
    else runBlack = 0;

    if (first === null) first = f;
    else if (firstEvent === null) {
      let moved = 0;
      for (let k = 0; k < n; k++) if (Math.abs(f[k]! - first[k]!) > PX.change) moved++;
      if (moved >= MIN_CHANGED) firstEvent = i / fps;
    }

    if (prev) {
      let maxDiff = 0, changed = 0, up = 0, down = 0;
      for (let k = 0; k < n; k++) {
        const a = prev[k]!, c = f[k]!;
        const d = Math.abs(c - a);
        if (d > maxDiff) maxDiff = d;
        if (d > PX.change) changed++;
        if (d > PX.safeChange) inside[k] ? motionIn++ : motionOut++;
        const la = LIN[a]!, lc = LIN[c]!;
        if (Math.min(la, lc) < 0.8) {
          if (lc - la >= 0.1) up++;
          else if (la - lc >= 0.1) down++;
        }
      }
      if (maxDiff <= PX.frozen) bestFrozen = Math.max(bestFrozen, ++runFrozen);
      else runFrozen = 0;
      if (changed < MIN_CHANGED) bestStatic = Math.max(bestStatic, ++runStatic);
      else runStatic = 0;
      const isUp = up / n >= flashArea, isDown = down / n >= flashArea;
      if (isUp && isDown) {
        // two big areas flash out of phase (for example a swapping checkerboard): a transition every time
        transitions.push(i);
        lastDir = 0;
      } else if (isUp || isDown) {
        const dir = isUp ? 1 : -1;
        if (dir !== lastDir) {
          transitions.push(i);
          lastDir = dir;
        }
      }
    }

    if (b && outsideArea > 0 && i % sampleEvery === 0) {
      const hist = new Uint32Array(256);
      for (let k = 0; k < n; k++) hist[f[k]!]!++;
      let mode = 0;
      for (let v = 1; v < 256; v++) if (hist[v]! > hist[mode]!) mode = v;
      let other = 0;
      for (let k = 0; k < n; k++) if (!inside[k] && Math.abs(f[k]! - mode) > PX.background) other++;
      contentShares.push(other / outsideArea);
    }
    prev = f;
  };

  const r = await run(
    "ffmpeg",
    ["-v", "error", "-i", file, "-map", "0:v:0", "-vf", `scale=${w}:${h}:flags=area:out_range=full,format=gray`, "-f", "rawvideo", "-"],
    (chunk) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let off = 0;
      while (pending.length - off >= n) {
        onFrame(new Uint8Array(pending.subarray(off, off + n)));
        off += n;
      }
      pending = pending.subarray(off);
    }
  );
  if (r.code !== 0) fail("ffmpeg", file, r.stderr);

  let maxTrans = 0;
  for (let s = 0, e = 0; e < transitions.length; e++) {
    while (transitions[e]! - transitions[s]! >= fps) s++;
    maxTrans = Math.max(maxTrans, e - s + 1);
  }
  contentShares.sort((x, y) => x - y);
  const p95 = contentShares.length ? contentShares[Math.min(contentShares.length - 1, Math.floor(contentShares.length * 0.95))]! : null;
  const round = (x: number) => Math.round(x * 1000) / 1000;
  return {
    frames,
    scaled: [w, h],
    longest_black_s: round(bestBlack / fps),
    // runs count frame pairs, so a run of k equal pairs is k+1 equal frames shown for k/fps more
    longest_frozen_s: round(bestFrozen / fps),
    longest_static_s: round(bestStatic / fps),
    first_event_s: firstEvent === null ? null : round(firstEvent),
    safe_motion_outside: b ? (motionIn + motionOut ? round(motionOut / (motionIn + motionOut)) : 0) : null,
    safe_content_outside_p95: p95 === null ? null : round(p95),
    max_flashes_per_s: Math.floor(maxTrans / 2),
  };
}

/** 2nd-order Butterworth high-pass (RBJ cookbook), applied twice = 4th order. */
function highpass(fc: number, fs: number) {
  const w0 = (2 * Math.PI * fc) / fs;
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const cos = Math.cos(w0);
  const a0 = 1 + alpha;
  const b0 = (1 + cos) / 2 / a0, b1 = -(1 + cos) / a0, b2 = b0;
  const a1 = (-2 * cos) / a0, a2 = (1 - alpha) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x: number) => {
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
}

export async function audioStats(file: string): Promise<AudioStats> {
  const RATE = 48000;
  const win = RATE / 100; // 10 ms
  const silentRms = 10 ** (-50 / 20);
  const hp1 = highpass(8000, RATE), hp2 = highpass(8000, RATE);
  let clipped = 0, eAll = 0, eHf = 0;
  let winSum = 0, winN = 0, runSilent = 0, bestSilent = 0;
  let pending: Buffer = Buffer.alloc(0);

  const pcm = run("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", "-ac", "2", "-ar", String(RATE), "-f", "f32le", "-"], (chunk) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    const frames = Math.floor(pending.length / 8);
    for (let i = 0; i < frames; i++) {
      const l = pending.readFloatLE(i * 8), r = pending.readFloatLE(i * 8 + 4);
      if (Math.abs(l) >= 0.999) clipped++;
      if (Math.abs(r) >= 0.999) clipped++;
      const m = (l + r) / 2;
      eAll += m * m;
      const hf = hp2(hp1(m));
      eHf += hf * hf;
      winSum += m * m;
      if (++winN === win) {
        if (Math.sqrt(winSum / win) < silentRms) bestSilent = Math.max(bestSilent, ++runSilent);
        else runSilent = 0;
        winSum = 0;
        winN = 0;
      }
    }
    pending = pending.subarray(frames * 8);
  });
  const loud = run("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-map", "0:a:0", "-af", "ebur128=peak=true", "-f", "null", "-"]);
  const [p, l] = await Promise.all([pcm, loud]);
  if (p.code !== 0) fail("ffmpeg", file, p.stderr);
  if (l.code !== 0) fail("ffmpeg", file, l.stderr);
  const summary = l.stderr.slice(l.stderr.lastIndexOf("Summary:"));
  const pick = (re: RegExp) => {
    const m = re.exec(summary);
    return m ? num(m[1]) : null;
  };
  return {
    lufs_i: pick(/I:\s+(-?[\d.]+|-inf) LUFS/),
    true_peak_dbtp: pick(/Peak:\s+(-?[\d.]+|-inf) dBFS/),
    lra_lu: pick(/LRA:\s+(-?[\d.]+) LU/),
    clipped_samples: clipped,
    longest_silence_s: Math.round((bestSilent / 100) * 100) / 100,
    hf_share_db: eAll > 0 && eHf > 0 ? Math.round(10 * Math.log10(eHf / eAll) * 10) / 10 : null,
  };
}

function cacheFile(sha: string): string {
  return path.join(studioDir(), "qa", "cache", `${sha}-${ANALYSIS_VERSION}.json`);
}

function boxKey(box: SafeBox): string {
  return [...box.frame, ...box.x, ...box.y].join("_");
}

/** Analyse one MP4; reuses the cached result for the same file content, box and analysis version. */
export async function analyze(file: string, box: SafeBox = DEFAULT_SAFE_BOX, opts: { cache?: boolean } = {}): Promise<Analysis> {
  if (!fs.existsSync(file)) throw new MfError("E_FILE_NOT_FOUND", `${file} does not exist`, "give the path of an MP4 file");
  const t0 = Date.now();
  const sha = await sha256File(file);
  const cf = cacheFile(`${sha}-${boxKey(box)}`);
  if (opts.cache !== false && fs.existsSync(cf)) {
    try {
      const a = JSON.parse(fs.readFileSync(cf, "utf-8")) as Analysis;
      if (a.version === ANALYSIS_VERSION && a.sha256 === sha) return { ...a, file, seconds: Math.round((Date.now() - t0) / 100) / 10 };
    } catch {
      // broken cache file: analyse again
    }
  }
  const p = await probe(file);
  const [video, audio] = await Promise.all([videoStats(file, p, box), p.has_audio ? audioStats(file) : Promise.resolve(null)]);
  const a: Analysis = { version: ANALYSIS_VERSION, file, sha256: sha, probe: p, video, audio, seconds: Math.round((Date.now() - t0) / 100) / 10 };
  if (opts.cache !== false) {
    fs.mkdirSync(path.dirname(cf), { recursive: true });
    fs.writeFileSync(cf + ".tmp", JSON.stringify(a));
    fs.renameSync(cf + ".tmp", cf);
  }
  return a;
}
