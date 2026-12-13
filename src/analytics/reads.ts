/**
 * Day-3 / day-7 paste routine (ANA-3). The user fills a small text file per read with numbers
 * from YouTube Studio; `paste` checks it and appends a `read` row to
 * `channels/<channel>/analytics/reads.jsonl`; `status` lists missing reads and uploads whose
 * video id or upload time was never recorded. Pure code, no agent call.
 *
 * User choices 2026-12-14: fill-in file under `mf analytics`; YouTube only; fields views,
 * avg % viewed, avg duration, viewed vs swiped away, likes, comments, shares, subscribers;
 * own store (reads.jsonl, `read` contract); a read is due from day N (N x 24 h after upload)
 * and a late read still counts (late = more than (N + 1) x 24 h after upload).
 */
import fs from "node:fs";
import path from "node:path";

import { validateContract } from "../contracts/index.js";
import { PackSchema } from "../contracts/pack.js";
import { READ_VERSION, type ReadRow } from "../contracts/read.js";
import { MfError, toErrorInfo } from "../core/errors.js";

export const READ_DAYS = [3, 7] as const;
export type ReadDay = (typeof READ_DAYS)[number];
const HOUR = 3_600_000;

/** One uploaded (or planned) YouTube release, from its youtube/pack.json. */
export interface Upload {
  /** Release folder (holds release.json), relative to the channel folder. */
  release: string;
  pack: string;
  title: string | null;
  video_id: string | null;
  uploaded_at: string | null;
  planned: string | null;
  home_tz: string;
}

/** The channel folder: the nearest folder at or above `from` that holds channel.json. */
export function channelDirOf(from: string): string | null {
  let dir = path.resolve(from);
  for (;;) {
    if (fs.existsSync(path.join(dir, "channel.json"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function readUpload(packFile: string, channelDir: string): Upload {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(packFile, "utf-8"));
  } catch (err) {
    throw new MfError("E_JSON_PARSE", `${packFile}: ${(err as Error).message}`, "fix the JSON, or make the pack again with mf release pack --force");
  }
  const ok = validateContract("pack", raw);
  if (!ok.ok) throw new MfError("E_CONTRACT_INVALID", `${packFile}: ${ok.errors.slice(0, 3).join("; ")}`, "make the pack again with mf release pack --force");
  const p = ok.data as ReturnType<typeof PackSchema.parse>;
  const u = p.upload;
  return {
    release: path.relative(channelDir, path.dirname(path.dirname(packFile))),
    pack: packFile,
    title: p.title,
    video_id: u.video_id,
    uploaded_at: u.uploaded_at,
    planned: u.planned ?? null,
    home_tz: u.home_tz ?? "UTC",
  };
}

export interface Uploads {
  uploads: Upload[];
  /** pack.json files that could not be read; one bad pack does not stop the others. */
  broken: { pack: string; message: string }[];
}

/**
 * Every youtube/pack.json under the channel's releases folder. Hidden folders and `hf_*`
 * folders (HyperFrames compositions, never packs) are not searched.
 */
export function listUploads(channelDir: string): Uploads {
  const root = path.join(channelDir, "releases");
  const out: Uploads = { uploads: [], broken: [] };
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith(".") || e.name.startsWith("hf_")) continue;
      const sub = path.join(dir, e.name);
      const pack = path.join(sub, "pack.json");
      if (e.name === "youtube" && fs.existsSync(pack)) {
        try {
          out.uploads.push(readUpload(pack, channelDir));
        } catch (err) {
          out.broken.push({ pack: path.relative(channelDir, pack), message: toErrorInfo(err).message });
        }
      } else walk(sub);
    }
  };
  if (fs.existsSync(root)) walk(root);
  out.uploads.sort((a, b) => a.release.localeCompare(b.release));
  return out;
}

const inside = (child: string, parent: string) => child === parent || child.startsWith(parent + path.sep);

/** The one YouTube upload of a release folder, of a folder above it, or of a path inside it. */
export function uploadIn(folder: string, channelDir: string): Upload {
  const abs = path.resolve(folder);
  if (!fs.existsSync(abs)) throw new MfError("E_FILE_NOT_FOUND", `${folder} does not exist`, "give the release folder that holds release.json");
  const { uploads, broken } = listUploads(channelDir);
  const found = uploads.filter((u) => {
    const r = path.resolve(channelDir, u.release);
    return inside(r, abs) || inside(abs, r);
  });
  if (!found.length) {
    const bad = broken.find((b) => inside(path.resolve(channelDir, b.pack), abs) || inside(abs, path.dirname(path.dirname(path.resolve(channelDir, b.pack)))));
    if (bad) throw new MfError("E_CONTRACT_INVALID", `${bad.pack}: ${bad.message}`, "make the pack again with mf release pack --force");
    throw new MfError("E_FILE_NOT_FOUND", `no youtube/pack.json in ${folder}`, "make the packs first: mf release pack <video>");
  }
  if (found.length > 1) throw new MfError("E_USAGE", `${found.length} YouTube packs under ${folder}: ${found.map((u) => u.release).join(", ")}`, "give one release folder (the one with release.json)");
  return found[0]!;
}

export const readsFile = (channelDir: string) => path.join(channelDir, "analytics", "reads.jsonl");

/** All reads; for a (video, day) pasted twice the last row wins. */
export function loadReads(channelDir: string): ReadRow[] {
  const file = readsFile(channelDir);
  if (!fs.existsSync(file)) return [];
  const byKey = new Map<string, ReadRow>();
  fs.readFileSync(file, "utf-8")
    .split("\n")
    .forEach((line, i) => {
      if (!line.trim()) return;
      let row: unknown;
      try {
        row = JSON.parse(line);
      } catch (err) {
        throw new MfError("E_JSON_PARSE", `${file} line ${i + 1}: ${(err as Error).message}`, "fix or delete that line by hand (a cut-off last line comes from an interrupted paste)");
      }
      const ok = validateContract("read", row);
      if (!ok.ok) throw new MfError("E_CONTRACT_INVALID", `${file} line ${i + 1}: ${ok.errors.slice(0, 3).join("; ")}`, "fix that line by hand");
      const r = ok.data as ReadRow;
      byKey.set(`${r.platform}/${r.video_id}/${r.day}`, r);
    });
  return [...byKey.values()];
}

/** A folder as the user would type it from the current folder (absolute when it is not below it). */
function typed(abs: string): string {
  const rel = path.relative(process.cwd(), abs);
  return rel === "" ? "." : rel.startsWith("..") || path.isAbsolute(rel) ? abs : rel;
}

const releaseDir = (u: Upload) => typed(path.dirname(path.dirname(u.pack)));
const doneHint = (u: Upload) => `after the upload run: mf release done ${releaseDir(u)} --platform youtube --url <link>`;

/** When a read becomes due: upload + day x 24 h. */
export const dueAt = (uploadedAt: string, day: ReadDay) => new Date(Date.parse(uploadedAt) + day * 24 * HOUR);
/** A read more than one day after its due day is late (stored, flagged in status). */
export const isLate = (r: Pick<ReadRow, "age_h" | "day">) => r.age_h > (r.day + 1) * 24;

/** Fields the user fills, in template order: key, label, where to find it in Studio. */
const FIELDS = [
  ["views", "Views", "Studio > Content > the Short > Analytics > Overview: Views"],
  ["avg_view_pct", "Average percentage viewed (%)", "Analytics > Engagement"],
  ["avg_view_s", "Average view duration (m:ss or seconds)", "Analytics > Engagement"],
  ["viewed_pct", "Viewed vs swiped away: Viewed (%)", "Analytics > Overview (Shorts only)"],
  ["likes", "Likes", "Analytics > Engagement"],
  ["comments", "Comments", "Content list"],
  ["shares", "Shares", "Analytics > Engagement"],
  ["subs_gained", "Subscribers gained", "Analytics > Audience (net; may be negative)"],
  ["note", "Note (free text, optional)", ""],
] as const;
type Field = (typeof FIELDS)[number][0];
const PCT_FIELDS = new Set<Field>(["avg_view_pct", "viewed_pct"]);

const SEP = "--- fill in below; leave a field blank when Studio does not show it ---";

function needsUploadTime(u: Upload): asserts u is Upload & { video_id: string; uploaded_at: string } {
  if (!u.video_id) throw new MfError("E_USAGE", `${u.release}: no YouTube video id recorded yet`, doneHint(u));
  if (!u.uploaded_at) throw new MfError("E_USAGE", `${u.release}: video id ${u.video_id} has no upload time`, `record it again with the time: ${doneHint(u)}`);
}

/** The fill-in file for one read. Only video_id and day are read back; the rest is for the user. */
export function templateText(u: Upload, day: ReadDay): string {
  needsUploadTime(u);
  const pad = Math.max(...FIELDS.map(([k]) => k.length)) + 2;
  return [
    `# Day-${day} read of a YouTube Short (ANA-3). Fill the numbers from YouTube Studio, then run:`,
    `#   mf analytics paste <this file>`,
    `# Do not change the lines above the --- line. Comments start with "# " (hash + space).`,
    `video_id: ${u.video_id}`,
    `day: ${day}`,
    `title: ${u.title ?? ""}`,
    `release: ${u.release}`,
    `uploaded_at: ${u.uploaded_at}`,
    `due_from: ${dueAt(u.uploaded_at, day).toISOString()}`,
    SEP,
    `${"read_at:".padEnd(pad)}# when you read the numbers: YYYY-MM-DD HH:MM in ${u.home_tz}; blank = when you paste`,
    ...FIELDS.map(([k, label, where]) => `${(k + ":").padEnd(pad)}# ${label}${where ? `; ${where}` : ""}`),
    "",
  ].join("\n");
}

function checkZone(tz: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    throw new MfError("E_CONTRACT_INVALID", `home_tz "${tz}" is not a time zone`, "fix upload.home_tz in the pack (an IANA name such as Asia/Colombo)");
  }
}

/** UTC time of a wall-clock time in a time zone ("YYYY-MM-DD HH:MM"); null if not a real time. */
export function zonedToUtc(local: string, tz: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const check = new Date(wall);
  // 2026-02-30 would roll over to 2 March: refuse it
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || h > 23 || mi > 59) return null;
  const offset = (t: number) => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
        .formatToParts(new Date(t))
        .map((p) => [p.type, p.value]),
    );
    return Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!) - t;
  };
  let t = wall - offset(wall);
  t = wall - offset(t); // second pass: right offset near a DST change
  return new Date(t);
}

/**
 * A value as Studio shows it: "1,234", "74.5%" (percent fields only), "0:13" / "1:02" (duration),
 * "+3" or "−1" (subscribers); "—" or "-" means Studio shows no number (null).
 */
function num(key: Field, v: string): number | null {
  let s = v.trim().replace(/^−/, "-");
  if (s === "—" || s === "-" || s === "–") return null;
  if (PCT_FIELDS.has(key)) s = s.replace(/\s*%$/, "");
  if (key === "avg_view_s") {
    const ms = /^(\d+):([0-5]\d)$/.exec(s);
    if (ms) return Number(ms[1]) * 60 + Number(ms[2]);
  }
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, ""); // thousands commas only
  if (!/^[+-]?\d+(\.\d+)?$/.test(s)) throw new Error(`${key}: "${v}" is not a number${key === "avg_view_s" ? " (use seconds or m:ss)" : ""}`);
  return Number(s);
}

/** Split a file into its header and body key/values. */
function readLines(text: string): { head: Record<string, string>; body: Record<string, string>; bad: string[] } {
  const head: Record<string, string> = {};
  const body: Record<string, string> = {};
  const bad: string[] = [];
  let target = head;
  for (const raw of text.split("\n")) {
    if (raw.startsWith("---")) {
      target = body;
      continue;
    }
    if (/^\s*#/.test(raw) || !raw.trim()) continue;
    const at = raw.indexOf(":");
    if (at < 0) {
      bad.push(`"${raw.trim()}" is not "key: value"`);
      continue;
    }
    // A template comment follows 2+ spaces (or stands right after the key) and starts with "# ".
    // A single "# " inside a typed value (a note) is kept, and so is a hashtag (#shorts).
    const value = raw.slice(at + 1).replace(/^\s*# .*$/, "").replace(/\s{2,}# .*$/, "").trim();
    target[raw.slice(0, at).trim()] = value;
  }
  return { head, body, bad };
}

/**
 * Parse a filled file into a read row. The upload (release, title, upload time, time zone) comes
 * from the channel's pack with that video id, never from the file's header, so an edited header
 * or a file of another channel cannot store a wrong row.
 */
export function parsePaste(text: string, channelDir: string, now: Date = new Date()): ReadRow {
  const { head, body, bad } = readLines(text);
  if (!head.video_id) bad.push("header line video_id is missing");
  if (head.day !== "3" && head.day !== "7") bad.push(`header line day is "${head.day ?? ""}", not 3 or 7`);
  const known = new Set<string>(["read_at", ...FIELDS.map(([k]) => k)]);
  for (const k of Object.keys(body)) if (!known.has(k)) bad.push(`unknown field ${k}`);
  const values: Partial<Record<Field, number | null>> = {};
  for (const [k] of FIELDS) {
    if (k === "note") continue;
    const v = body[k] ?? "";
    try {
      values[k] = v === "" ? null : num(k, v);
    } catch (err) {
      bad.push((err as Error).message);
    }
  }
  if (bad.length) throw new MfError("E_PASTE_INVALID", bad.join("; "), "fix those lines in the file and paste again");

  const u = listUploads(channelDir).uploads.find((x) => x.video_id === head.video_id);
  if (!u) throw new MfError("E_PASTE_INVALID", `no YouTube pack in ${channelDir} has video id ${head.video_id}`, "paste into the channel of this upload (--channel), or record the id: mf release done <release> --platform youtube --url <link>");
  needsUploadTime(u);
  checkZone(u.home_tz);

  let readAt = now;
  if (body.read_at) {
    const r = /([zZ]|[+-]\d{2}:?\d{2})$/.test(body.read_at) ? new Date(body.read_at) : zonedToUtc(body.read_at, u.home_tz);
    if (!r || Number.isNaN(r.getTime())) throw new MfError("E_PASTE_INVALID", `read_at "${body.read_at}" is not a real YYYY-MM-DD HH:MM time`, "fix read_at, or leave it blank for now");
    readAt = r;
  }
  if (readAt.getTime() > now.getTime() + 5 * 60_000) throw new MfError("E_PASTE_INVALID", `read_at ${readAt.toISOString()} is in the future`, `give the time in ${u.home_tz}, or leave it blank for now`);

  const row = {
    schema: "read",
    version: READ_VERSION,
    platform: "youtube",
    video_id: u.video_id,
    title: u.title,
    release: u.release,
    day: Number(head.day),
    uploaded_at: u.uploaded_at,
    read_at: readAt.toISOString(),
    age_h: Math.round(((readAt.getTime() - Date.parse(u.uploaded_at)) / HOUR) * 10) / 10,
    views: values.views ?? null,
    avg_view_pct: values.avg_view_pct ?? null,
    avg_view_s: values.avg_view_s ?? null,
    viewed_pct: values.viewed_pct ?? null,
    likes: values.likes ?? null,
    comments: values.comments ?? null,
    shares: values.shares ?? null,
    subs_gained: values.subs_gained ?? null,
    note: body.note || null,
  };
  const ok = validateContract("read", row);
  if (!ok.ok) throw new MfError("E_PASTE_INVALID", ok.errors.join("; "), "fix those values in the file (counts are whole numbers >= 0, percentages 0-100) and paste again");
  return ok.data as ReadRow;
}

/** Check a parsed read against the store and append it. */
export function appendRead(channelDir: string, row: ReadRow, force = false): void {
  const due = dueAt(row.uploaded_at, row.day as ReadDay);
  // raw times, not the rounded age_h: a read 3 minutes early is still early
  if (!force && Date.parse(row.read_at) < due.getTime()) {
    throw new MfError("E_READ_EARLY", `day-${row.day} read at ${row.read_at} is before its due time ${due.toISOString()} (upload + ${row.day * 24} h)`, `read again after ${due.toISOString()}, or pass --force`);
  }
  const old = loadReads(channelDir).find((r) => r.platform === row.platform && r.video_id === row.video_id && r.day === row.day);
  if (old && !force) throw new MfError("E_READ_EXISTS", `the day-${row.day} read of ${row.video_id} is already stored (read at ${old.read_at})`, "pass --force to replace it (the new row wins)");
  const file = readsFile(channelDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(row) + "\n");
}

export type ReadState = "done" | "missing" | "not due";

export interface UploadStatus {
  release: string;
  title: string | null;
  video_id: string | null;
  uploaded_at: string | null;
  planned: string | null;
  reads: Record<string, { state: ReadState; due_from: string; read_at?: string; late?: boolean }>;
}

export interface Status {
  uploads: UploadStatus[];
  /** One line per gap: a missing read, an upload with no video id or no upload time, a bad pack. */
  gaps: string[];
}

/** Grace after a planned time before a missing video id counts as a gap. */
const RECORD_GRACE_H = 24;

export function analyticsStatus(channelDir: string, now: Date = new Date()): Status {
  const reads = loadReads(channelDir);
  const { uploads, broken } = listUploads(channelDir);
  const out: Status = { uploads: [], gaps: broken.map((b) => `${b.pack}: cannot read (${b.message}); make the pack again with mf release pack --force`) };
  for (const u of uploads) {
    const s: UploadStatus = { release: u.release, title: u.title, video_id: u.video_id, uploaded_at: u.uploaded_at, planned: u.planned, reads: {} };
    out.uploads.push(s);
    if (!u.video_id) {
      if (u.planned && now.getTime() > Date.parse(u.planned) + RECORD_GRACE_H * HOUR) {
        out.gaps.push(`${u.release}: planned ${u.planned}, but no YouTube video id recorded (${doneHint(u)})`);
      }
      continue;
    }
    if (!u.uploaded_at) {
      out.gaps.push(`${u.release}: video id ${u.video_id} has no upload time, so reads cannot be timed (${doneHint(u)})`);
      continue;
    }
    for (const day of READ_DAYS) {
      const due = dueAt(u.uploaded_at, day);
      const r = reads.find((x) => x.video_id === u.video_id && x.day === day);
      if (r) s.reads[`day${day}`] = { state: "done", due_from: due.toISOString(), read_at: r.read_at, late: isLate(r) };
      else if (now >= due) {
        s.reads[`day${day}`] = { state: "missing", due_from: due.toISOString() };
        out.gaps.push(`${u.release}: day-${day} read missing (due from ${due.toISOString()}; mf analytics template ${releaseDir(u)} --day ${day})`);
      } else s.reads[`day${day}`] = { state: "not due", due_from: due.toISOString() };
    }
  }
  return out;
}
