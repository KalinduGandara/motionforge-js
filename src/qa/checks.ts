/**
 * QA v0 checks (QUA-2): thresholds applied to one Analysis, written as a `qa` contract object.
 * Every check is advisory (R-3): nothing blocks a release until the QUA-6 calibration passes.
 * Thresholds are start values from the quality plan (section 1) and the requirements (Q-xx);
 * none is validated yet, so `calibration[id].validated` is false for all of them.
 */
import fs from "node:fs";
import type { z } from "zod/v4";

import { CONTRACT_VERSION } from "../contracts/common.js";
import type { QaCheckSchema, QaSchema } from "../contracts/qa.js";
import { MfError } from "../core/errors.js";
import { DEFAULT_SAFE_BOX, type Analysis, type SafeBox } from "./analyze.js";

export type QaCheck = z.output<typeof QaCheckSchema>;
export type QaReport = z.output<typeof QaSchema>;

type Value = number | string | boolean | null;

interface Rule {
  id: string;
  name: string;
  threshold: Value;
  /** null value = skip (the file has no such data). */
  value(a: Analysis): Value | undefined;
  pass(v: Value, a: Analysis): boolean;
  code: string;
  hint: string;
}

const isNum = (v: Value): v is number => typeof v === "number";

/** Shared by Q-04 tags: a tag must be exactly bt709. */
const bt709 = (v: Value) => v === "bt709";

export const RULES: Rule[] = [
  {
    id: "Q-04.pix_fmt", name: "pixel format yuv420p", threshold: "yuv420p",
    value: (a) => a.probe.pix_fmt, pass: (v) => v === "yuv420p",
    code: "Q04_PIX_FMT", hint: "encode with -pix_fmt yuv420p",
  },
  {
    id: "Q-04.primaries", name: "colour primaries tagged BT.709", threshold: "bt709",
    value: (a) => a.probe.color_primaries ?? "untagged", pass: bt709,
    code: "Q04_COLOUR_TAGS", hint: "encode with -color_primaries bt709 -color_trc bt709 -colorspace bt709",
  },
  {
    id: "Q-04.transfer", name: "transfer tagged BT.709", threshold: "bt709",
    value: (a) => a.probe.color_transfer ?? "untagged", pass: bt709,
    code: "Q04_COLOUR_TAGS", hint: "encode with -color_primaries bt709 -color_trc bt709 -colorspace bt709",
  },
  {
    id: "Q-04.matrix", name: "matrix tagged BT.709", threshold: "bt709",
    value: (a) => a.probe.color_space ?? "untagged", pass: bt709,
    code: "Q04_COLOUR_TAGS", hint: "encode with -color_primaries bt709 -color_trc bt709 -colorspace bt709",
  },
  {
    id: "Q-04.range", name: "limited (tv) range, tagged", threshold: "tv",
    value: (a) => a.probe.color_range ?? "untagged", pass: (v) => v === "tv",
    code: "Q04_RANGE", hint: "encode with -color_range tv",
  },
  {
    id: "Q-06.fps", name: "frame rate 60 (30 allowed for calm scenes)", threshold: "60 or 30",
    value: (a) => (a.probe.fps === null ? null : Math.round(a.probe.fps * 1000) / 1000),
    pass: (v) => v === 60 || v === 30,
    code: "Q06_FPS", hint: "render at a constant 60 fps (--fps 60)",
  },
  {
    id: "Q-06.frame_count", name: "decoded frames = fps x duration (+/- 1)", threshold: 1,
    value: (a) => (a.probe.fps && a.probe.duration_s ? Math.abs(a.video.frames - Math.round(a.probe.fps * a.probe.duration_s)) : null),
    pass: (v) => isNum(v) && v <= 1,
    code: "Q06_FRAME_COUNT", hint: "frames were dropped or duplicated: re-encode with a constant frame rate (-r 60, no -vsync drop)",
  },
  {
    id: "Q-06.black", name: "longest black stretch (s)", threshold: 0.1,
    value: (a) => a.video.longest_black_s, pass: (v) => isNum(v) && v <= 0.1,
    code: "Q06_BLACK", hint: "remove black frames at the start/end (no fade to black, no end flash)",
  },
  {
    id: "Q-06.frozen", name: "longest frozen stretch (s)", threshold: 0.1,
    value: (a) => a.video.longest_frozen_s, pass: (v) => isNum(v) && v <= 0.1,
    code: "Q06_FROZEN", hint: "a still hold is fine only if scripted (an end card); else keep something moving",
  },
  {
    id: "Q-13.first_event", name: "first visible change (s)", threshold: 1.0,
    // no change at all is a fail ("never"), not a skip
    value: (a) => a.video.first_event_s ?? "never", pass: (v) => isNum(v) && v <= 1.0,
    code: "Q13_SLOW_START", hint: "start the action in the first second (shorter intro, earlier first hit)",
  },
  {
    id: "Q-13.static", name: "longest stretch without visible change (s)", threshold: 3.0,
    value: (a) => a.video.longest_static_s, pass: (v) => isNum(v) && v <= 3.0,
    code: "Q13_DEAD_STRETCH", hint: "cut the quiet stretch or add motion in it (seed search: pacing score)",
  },
  {
    id: "Q-14.safe_motion", name: "share of motion outside the safe box", threshold: 0.1,
    value: (a) => a.video.safe_motion_outside, pass: (v) => isNum(v) && v <= 0.1,
    code: "Q14_SAFE_ZONE", hint: "keep moving key content inside the safe box (platform buttons and captions cover the edges)",
  },
  {
    id: "Q-14.safe_content", name: "share of the outside area unlike the background (p95)", threshold: 0.1,
    value: (a) => a.video.safe_content_outside_p95, pass: (v) => isNum(v) && v <= 0.1,
    code: "Q14_SAFE_ZONE", hint: "move text and key objects inside the safe box; keep the edges plain background",
  },
  {
    id: "Q-19.flashes", name: "most flashes in any 1 s", threshold: 3,
    value: (a) => a.video.max_flashes_per_s, pass: (v) => isNum(v) && v <= 3,
    code: "Q19_FLASHES", hint: "slow down or shrink the flashes (no more than 3 per second; smaller bright area)",
  },
  {
    id: "Q-09.lufs", name: "integrated loudness (LUFS)", threshold: "-14 +/- 1",
    value: (a) => (a.audio ? a.audio.lufs_i : null), pass: (v) => isNum(v) && Math.abs(v + 14) <= 1,
    code: "Q09_LOUDNESS", hint: "master to -14 LUFS (two-pass loudnorm in the mastering step)",
  },
  {
    id: "Q-09.true_peak", name: "true peak (dBTP)", threshold: -1,
    value: (a) => (a.audio ? a.audio.true_peak_dbtp : null), pass: (v) => isNum(v) && v <= -1,
    code: "Q09_TRUE_PEAK", hint: "lower the limiter ceiling to -1 dBTP or below",
  },
  {
    id: "Q-09.clipping", name: "clipped samples", threshold: 0,
    value: (a) => (a.audio ? a.audio.clipped_samples : null), pass: (v) => v === 0,
    code: "Q09_CLIPPING", hint: "lower the gain before the limiter; check the loudest hits",
  },
  {
    id: "Q-09.lra", name: "loudness range (LU)", threshold: "4-8",
    value: (a) => (a.audio ? a.audio.lra_lu : null), pass: (v) => isNum(v) && v >= 4 && v <= 8,
    code: "Q09_LRA", hint: "below 4: add quiet/loud contrast; above 8: compress the mix more",
  },
  {
    id: "Q-11.silence", name: "longest silence below -50 dBFS (s)", threshold: 0.5,
    value: (a) => (a.audio ? a.audio.longest_silence_s : null), pass: (v) => isNum(v) && v <= 0.5,
    code: "Q11_SILENCE", hint: "fill the gap (ambient bed or more events), unless the silence is planned",
  },
  {
    id: "Q-11.hf_energy", name: "energy above 8 kHz vs all (dB)", threshold: -50,
    value: (a) => (a.audio ? a.audio.hf_share_db : null), pass: (v) => isNum(v) && v >= -50,
    code: "Q11_DULL", hint: "add a crisp transient layer to the hit sounds (energy above 8 kHz)",
  },
];

/** Strictest box over the platforms of a platforms.json (all `safe_zone` boxes intersected). */
export function safeBoxFromPlatforms(file: string): SafeBox {
  if (!fs.existsSync(file)) throw new MfError("E_FILE_NOT_FOUND", `${file} does not exist`, "give the channel's platforms.json");
  let j: { platforms?: Record<string, { safe_zone?: { value?: SafeBox } }> };
  try {
    j = JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch {
    throw new MfError("E_JSON_PARSE", `${file} is not valid JSON`, "fix the file");
  }
  const boxes = Object.values(j.platforms ?? {})
    .map((p) => p.safe_zone?.value)
    .filter((b): b is SafeBox => !!b && Array.isArray(b.frame) && Array.isArray(b.x) && Array.isArray(b.y));
  if (!boxes.length) return DEFAULT_SAFE_BOX;
  const [fw, fh] = boxes[0]!.frame;
  for (const b of boxes) {
    if (b.frame[0] !== fw || b.frame[1] !== fh) {
      throw new MfError("E_CONTRACT_INVALID", `${file}: safe_zone boxes use different frame sizes`, "give every safe_zone box for the same frame (1080x1920)");
    }
  }
  const box: SafeBox = {
    frame: [fw, fh],
    x: [Math.max(...boxes.map((b) => b.x[0])), Math.min(...boxes.map((b) => b.x[1]))],
    y: [Math.max(...boxes.map((b) => b.y[0])), Math.min(...boxes.map((b) => b.y[1]))],
  };
  if (box.x[0] >= box.x[1] || box.y[0] >= box.y[1]) {
    throw new MfError("E_CONTRACT_INVALID", `${file}: the safe_zone boxes do not overlap (x ${box.x.join("-")}, y ${box.y.join("-")})`, "fix the safe_zone boxes so they share an area");
  }
  return box;
}

export function buildReport(a: Analysis, opts: { runId?: string } = {}): QaReport {
  const checks: QaCheck[] = RULES.map((r) => {
    const raw = r.value(a);
    const value: Value = raw === undefined ? null : raw;
    const base = { id: r.id, name: r.name, value, threshold: r.threshold, mode: "advisory" as const };
    if (value === null) return { ...base, result: "skip" as const };
    if (r.pass(value, a)) return { ...base, result: "pass" as const };
    return { ...base, result: "fail" as const, code: r.code, hint: r.hint };
  });
  return {
    schema: "qa",
    version: CONTRACT_VERSION,
    ...(opts.runId ? { run_id: opts.runId } : {}),
    inputs: [{ file: a.file, sha256: a.sha256 }],
    checks,
    summary: { gate: "advisory-only", failed_gating: [] },
    calibration: Object.fromEntries(RULES.map((r) => [r.id, { validated: false }])),
  };
}
