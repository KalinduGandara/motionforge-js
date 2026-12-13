/**
 * Defect-injection kit (QUA-3): makes known-bad copies of a clean clip with ffmpeg, runs the qa
 * checks on clean and bad copies, and reports per check whether it catches its own defect.
 *
 * A check is "proven" on a clip only when it passes on the clean clip and fails on the bad copy.
 * When the clean clip already fails that check, the hit says nothing ("clean already fails").
 * Checks that fail on clean clips are listed as open findings; thresholds are not changed here
 * (user choice 2026-12-13: judged at the QUA-6 sitting).
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { MfError } from "../core/errors.js";
import { analyze, DEFAULT_SAFE_BOX, type SafeBox } from "./analyze.js";
import { buildReport, type QaReport } from "./checks.js";

/** Encoder settings that keep a copy a valid delivery file except for its one defect. */
const V_ENC = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv"];
const A_ENC = ["-c:a", "aac", "-b:a", "192k", "-ar", "48000"];
const V_COPY = ["-c:v", "copy"];
const A_COPY = ["-c:a", "copy"];
/** Keep the audio stream when there is one. */
const MAP_AUDIO = ["-map", "0:a?"];

/** V_ENC with some tag options replaced (each given as flag + value). */
function withTags(change: string[]): string[] {
  const out = [...V_ENC];
  for (let i = 0; i < change.length; i += 2) {
    const at = out.indexOf(change[i]!);
    if (at >= 0) out[at + 1] = change[i + 1]!;
    else out.push(change[i]!, change[i + 1]!);
  }
  return out;
}

/** Picture held on the frame at `fromS` until `toS`. */
function freeze(fps: number, fromS: number, toS: number): string[] {
  const graph = `[0:v]split[a][b];[a][b]freezeframes=first=${fromS * fps + 1}:last=${toS * fps}:replace=${fromS * fps}[v]`;
  return ["-filter_complex", graph, "-map", "[v]", ...MAP_AUDIO, ...V_ENC, ...A_COPY];
}

export interface Defect {
  id: string;
  /** Check ids that must fail on this copy. */
  targets: string[];
  about: string;
  /** Shortest clean clip (s) the defect fits in; a shorter clip gives "skip". */
  minS: number;
  /** The defect changes the sound, so a clip without audio gives "skip". */
  audio?: boolean;
  /** ffmpeg arguments between `-i <clean>` and the output path. */
  args(fps: number): string[];
}

export const DEFECTS: Defect[] = [
  { id: "pix444", targets: ["Q-04.pix_fmt"], about: "encoded as yuv444p", minS: 0, args: () => [...V_ENC.map((a) => (a === "yuv420p" ? "yuv444p" : a)), ...A_COPY] },
  // Re-encoded, not h264_metadata: the MP4 container keeps its own colour tags (colr box), which
  // ffprobe reports, so a bitstream-only change would not make a real untagged file.
  {
    id: "untagged", targets: ["Q-04.primaries", "Q-04.transfer", "Q-04.matrix"], about: "encoded with colour tags unspecified", minS: 0,
    // setparams clears the tags the decoded frames carry; the encoder would copy them otherwise
    args: () => [
      "-vf", "setparams=color_primaries=unknown:color_trc=unknown:colorspace=unknown",
      ...withTags(["-color_primaries", "unknown", "-color_trc", "unknown", "-colorspace", "unknown"]),
      ...A_COPY,
    ],
  },
  {
    id: "fullrange", targets: ["Q-04.range"], about: "full-range pixels, tagged full range", minS: 0,
    args: () => ["-vf", "scale=out_range=full", ...withTags(["-color_range", "pc"]), ...A_COPY],
  },
  { id: "fps50", targets: ["Q-06.fps"], about: "converted to 50 fps", minS: 0, args: () => ["-vf", "fps=50", ...V_ENC, ...A_COPY] },
  {
    // Caught today because the analysis decode (default frame-rate handling) fills the gap with
    // duplicates, so it counts more frames than fps x duration. If analyze.ts ever decodes with
    // -fps_mode passthrough, check that this defect is still proven.
    id: "dropframe", targets: ["Q-06.frame_count"], about: "3 frames dropped, timestamps kept (a gap)", minS: 10.1,
    args: () => ["-vf", "select='not(between(n,300,302))'", "-fps_mode", "passthrough", ...V_ENC, ...A_COPY],
  },
  { id: "black", targets: ["Q-06.black"], about: "0.5 s of black at 10 s", minS: 10.5, args: () => ["-vf", "drawbox=c=black:t=fill:enable='between(t,10,10.5)'", ...V_ENC, ...A_COPY] },
  { id: "freeze1s", targets: ["Q-06.frozen"], about: "picture frozen for 1 s at 10 s", minS: 11, args: (fps) => freeze(fps, 10, 11) },
  {
    id: "slowstart", targets: ["Q-13.first_event"], about: "first frame held 2 s before the action (audio delayed to match)", minS: 0,
    args: () => ["-vf", "tpad=start_duration=2:start_mode=clone", "-af", "adelay=2000:all=1", ...V_ENC, ...A_ENC],
  },
  { id: "dead4s", targets: ["Q-13.static"], about: "picture frozen for 4 s at 8 s", minS: 12, args: (fps) => freeze(fps, 8, 12) },
  {
    id: "outside", targets: ["Q-14.safe_motion"], about: "a 160 px box moving under the bottom platform UI (y 1550-1710)", minS: 0,
    args: () => ["-filter_complex", "color=c=white:s=160x160:r=60[box];[0:v][box]overlay=x='100+800*abs(sin(t))':y=1550:shortest=1[v]", "-map", "[v]", ...MAP_AUDIO, ...V_ENC, ...A_COPY],
  },
  {
    id: "flash", targets: ["Q-19.flashes"], about: "full-screen white flashes, 5 per second for 2 s at 8 s", minS: 10,
    args: () => ["-vf", "drawbox=c=white:t=fill:enable='between(t,8,10)*lt(mod(t,0.2),0.1)'", ...V_ENC, ...A_COPY],
  },
  { id: "quiet", targets: ["Q-09.lufs"], about: "6 dB quieter", minS: 0, audio: true, args: () => [...V_COPY, "-af", "volume=-6dB", ...A_ENC] },
  {
    id: "clip", targets: ["Q-09.true_peak", "Q-09.clipping"], about: "12 dB louder, hard-clipped in 16-bit", minS: 0, audio: true,
    args: () => [...V_COPY, "-af", "volume=12dB,aformat=sample_fmts=s16", ...A_ENC],
  },
  { id: "gap", targets: ["Q-11.silence"], about: "audio muted for 1 s at 8 s", minS: 9, audio: true, args: () => [...V_COPY, "-af", "volume=enable='between(t,8,9)':volume=0", ...A_ENC] },
  { id: "dull", targets: ["Q-11.hf_energy"], about: "low-pass at 6 kHz", minS: 0, audio: true, args: () => [...V_COPY, "-af", "lowpass=f=6000,lowpass=f=6000", ...A_ENC] },
];

/** Defects named in the plan that no v0 check covers yet. */
export const NOT_COVERED = [
  { id: "av_shift_30ms", about: "audio 30 ms late (Q-12 A/V offset needs event times; not in qa v0)" },
  { id: "no_dither", about: "banding from no dither (L2 banding check, CAMBI, not in qa v0)" },
];

const short = (text: string) => createHash("sha1").update(text).digest("hex").slice(0, 8);

/**
 * Makes (or reuses) one bad copy. The file name carries a hash of the clean clip's full path and
 * of the ffmpeg arguments, so a changed defect or a same-named clip from another folder never
 * reuses an old copy; a clean clip changed later is caught by the mtime test.
 */
export function makeDefect(clean: string, d: Defect, outDir: string, fps: number, force = false): string {
  const args = d.args(fps);
  const base = path.basename(clean, path.extname(clean));
  const out = path.join(outDir, `${base}.${short(path.resolve(clean))}.${d.id}.${short(JSON.stringify(args))}.mp4`);
  if (!force && fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(clean).mtimeMs) return out;
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = out.replace(/\.mp4$/, ".tmp.mp4");
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", clean, ...args, tmp], { encoding: "utf-8" });
  if (r.error) throw new MfError("E_TOOL_MISSING", "ffmpeg is not found", "install ffmpeg and put it on PATH");
  if (r.status !== 0) {
    fs.rmSync(tmp, { force: true });
    throw new MfError("E_TOOL_FAILED", `ffmpeg failed making ${d.id} from ${clean}: ${r.stderr.trim().slice(-300)}`, "check the clip and the ffmpeg version");
  }
  fs.renameSync(tmp, out);
  return out;
}

export type Outcome = "proven" | "missed" | "clean already fails" | "skip";

export interface TargetResult {
  outcome: Outcome;
  /** The check's value on the clean clip and on the bad copy (null: not measured). */
  clean: unknown;
  bad: unknown;
  /** Why the target was skipped. */
  why?: string;
}

export interface DefectResult {
  file: string | null;
  targets: Record<string, TargetResult>;
  /** Checks that pass on the clean clip and fail on the bad copy, besides the targets. */
  side_effects: string[];
}

export interface ClipResult {
  clip: string;
  clean: QaReport;
  defects: Record<string, DefectResult>;
}

const find = (r: QaReport, id: string) => r.checks.find((c) => c.id === id);
const result = (r: QaReport, id: string) => find(r, id)?.result ?? "skip";

/** proven only when the clean clip passes and the bad copy fails. */
export function outcomeOf(before: string, after: string): Outcome {
  if (before === "skip" || after === "skip") return "skip";
  if (before === "fail") return "clean already fails";
  return after === "fail" ? "proven" : "missed";
}

/** Why a defect cannot be applied to this clip, or null. */
function cannotApply(d: Defect, durationS: number | null, hasAudio: boolean): string | null {
  if (d.audio && !hasAudio) return "clean clip has no audio";
  if (d.minS > 0 && (durationS ?? 0) < d.minS) return `clean clip is shorter than ${d.minS} s`;
  return null;
}

export async function runKit(clean: string, outDir: string, opts: { box?: SafeBox; only?: string[]; force?: boolean } = {}): Promise<ClipResult> {
  const box = opts.box ?? DEFAULT_SAFE_BOX;
  const ca = await analyze(clean, box);
  const cleanReport = buildReport(ca);
  const fps = Math.round(ca.probe.fps ?? 60);
  const out: ClipResult = { clip: path.basename(clean), clean: cleanReport, defects: {} };
  for (const d of DEFECTS.filter((x) => !opts.only || opts.only.includes(x.id))) {
    const why = cannotApply(d, ca.probe.duration_s, ca.probe.has_audio);
    if (why) {
      const targets = Object.fromEntries(d.targets.map((t) => [t, { outcome: "skip" as const, clean: find(cleanReport, t)?.value ?? null, bad: null, why }]));
      out.defects[d.id] = { file: null, targets, side_effects: [] };
      continue;
    }
    const file = makeDefect(clean, d, outDir, fps, opts.force);
    const rep = buildReport(await analyze(file, box));
    const targets: Record<string, TargetResult> = {};
    for (const t of d.targets) {
      targets[t] = { outcome: outcomeOf(result(cleanReport, t), result(rep, t)), clean: find(cleanReport, t)?.value ?? null, bad: find(rep, t)?.value ?? null };
    }
    const newlyFailing = rep.checks.filter((c) => c.result === "fail" && result(cleanReport, c.id) === "pass");
    out.defects[d.id] = { file, targets, side_effects: newlyFailing.map((c) => c.id).filter((id) => !d.targets.includes(id)) };
  }
  return out;
}

const fmt = (v: unknown) => (v === null || v === undefined ? "-" : String(v));

/** Markdown report: per check hit counts over the clips, false alarms (clean fails), side effects, gaps. */
export function reportMarkdown(results: ClipResult[]): string {
  const lines: string[] = [];
  const n = results.length;
  lines.push(`# QA defect-injection report (QUA-3)`, "", `Clean clips: ${results.map((r) => r.clip).join(", ")}.`, "");
  lines.push(
    "## Does each check catch its own defect?",
    "",
    "Values: clean clip -> bad copy, per clip in the order above.",
    "",
    "| Defect | What | Check | Proven | Missed | Clean already fails | Skip | Values |",
    "|---|---|---|---|---|---|---|---|",
  );
  for (const d of DEFECTS.filter((x) => results.some((r) => r.defects[x.id]))) {
    for (const t of d.targets) {
      const per = results.map((r) => r.defects[d.id]?.targets[t]).filter((x): x is TargetResult => !!x);
      const count = (o: Outcome) => per.filter((x) => x.outcome === o).length;
      const values = per.map((x) => `${fmt(x.clean)} -> ${fmt(x.bad)}`).join("; ");
      lines.push(`| ${d.id} | ${d.about} | ${t} | ${count("proven")}/${n} | ${count("missed")} | ${count("clean already fails")} | ${count("skip")} | ${values} |`);
    }
  }
  lines.push("", "## Fails on the clean clips (open findings, thresholds kept; judge at QUA-6)", "", "| Clip | Check | Value | Limit |", "|---|---|---|---|");
  let any = false;
  for (const r of results) {
    for (const c of r.clean.checks.filter((x) => x.result === "fail")) {
      any = true;
      lines.push(`| ${r.clip} | ${c.id} | ${c.value} | ${c.threshold} |`);
    }
  }
  if (!any) lines.push("| (none) | | | |");
  lines.push("", "## Side effects (other checks that newly fail on a bad copy)", "");
  for (const d of DEFECTS) {
    const s = [...new Set(results.flatMap((r) => r.defects[d.id]?.side_effects ?? []))];
    if (s.length) lines.push(`- ${d.id}: ${s.join(", ")}`);
  }
  lines.push("", "## Not covered by qa v0", "", ...NOT_COVERED.map((x) => `- ${x.id}: ${x.about}`), "");
  return lines.join("\n");
}
