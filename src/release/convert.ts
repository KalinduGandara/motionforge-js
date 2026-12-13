/**
 * release.json -> pack.json (REL-4). The Python release tool (run in place by `mf release`) writes
 * one release.json per release folder; this turns it into one `pack` contract file per platform:
 * <release folder>/<platform>/pack.json. File paths in a pack are relative to the release folder.
 *
 * The same code imports old release.json files once (`imported_from` set). Facts an old file
 * does not have are written as "not recorded", never guessed.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { z } from "zod/v4";

import { validateContract } from "../contracts/index.js";
import { PACK_VERSION, type PackSchema } from "../contracts/pack.js";
import { MfError } from "../core/errors.js";

export type Pack = z.output<typeof PackSchema>;
export const PACK_PLATFORMS = ["youtube", "tiktok", "instagram", "facebook"] as const;
export type PackPlatform = (typeof PACK_PLATFORMS)[number];

const NOT_RECORDED = "not recorded (imported from an older release.json)";

/** The parts of release.json this reads (written by the release tool; older files lack some). */
interface ReleaseJson {
  video: string;
  thumbnail?: string | null;
  sha256: string;
  slot?: Slot;
  pinned_comment?: string;
  disclosure?: { ai_used?: boolean; reason?: string; how_made?: string; platforms?: Record<string, { answer?: string }> };
  licences?: string[];
  assets?: string[];
  platforms: Record<string, PlatformBlock>;
  uploads?: { platform: string; video_id?: string; time?: string }[];
}
interface Slot {
  utc?: string;
  tz?: string;
  home_tz?: string;
}
interface PlatformBlock {
  title?: string;
  description?: string;
  caption?: string;
  tags?: string[];
  category_id?: string;
  made_for_kids?: boolean;
  cover_timestamp_ms?: number | null;
  thumb_offset_ms?: number | null;
  slot?: Slot;
}

export interface ConvertOptions {
  /** Folder that holds release.json and the video. */
  releaseDir: string;
  /** Licence per inventory id (registry/licences.json). */
  inventory: Map<string, string>;
  run_id?: string | null;
  concept_id?: string | null;
  framework_version?: string | null;
  qa_ref?: string | null;
  /** channel.json made_for_kids, used when release.json has no YouTube block. */
  madeForKids?: boolean;
  /** Set for a one-time import of an old file: its path. */
  importedFrom?: string;
}

/** Licence per id from a registry/licences.json. An id with several records keeps the first licence text. */
export function loadInventory(file: string): Map<string, string> {
  const j = JSON.parse(fs.readFileSync(file, "utf-8")) as { records?: { id?: unknown; licence?: unknown }[] };
  const out = new Map<string, string>();
  for (const r of j.records ?? []) {
    if (typeof r.id === "string" && typeof r.licence === "string" && !out.has(r.id)) out.set(r.id, r.licence);
  }
  return out;
}

/** Inventory-style ids written inside brackets, also several in one: "(sample:sfx, music:midi)". */
const BRACKETS = /\(([^()]*)\)/g;
const ID_TOKEN = /[a-z][a-z0-9-]*:[a-z0-9][a-z0-9._@/-]*/g;

/**
 * Licence list: `assets` ids first (REL-3), then each free-text line. A line naming inventory ids
 * in brackets, like "(font:arial)" or "(sample:sfx, music:midi)", maps to those records; any other line is kept as id
 * "legacy" with the text as the licence. Nothing listed at all: one "legacy" "not recorded" entry.
 */
export function licenceList(r: ReleaseJson, inventory: Map<string, string>): Pack["licences"] {
  const out: Pack["licences"] = [];
  const seen = new Set<string>();
  const add = (id: string, licence: string) => {
    const key = `${id}\u0000${licence}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ id, licence });
    }
  };
  for (const id of r.assets ?? []) add(id, inventory.get(id) ?? "not in the inventory");
  for (const line of r.licences ?? []) {
    const ids = [...line.matchAll(BRACKETS)].flatMap((b) => [...b[1]!.matchAll(ID_TOKEN)].map((m) => m[0])).filter((id) => inventory.has(id));
    if (ids.length) for (const id of ids) add(id, inventory.get(id)!);
    else add("legacy", line);
  }
  if (!out.length) add("legacy", NOT_RECORDED);
  return out;
}

/** Hashtags as written in the description or caption (YouTube `tags` are search phrases, not hashtags). */
function hashtagsOf(block: PlatformBlock): string[] {
  const text = `${block.caption ?? ""} ${block.description ?? ""}`;
  return [...new Set([...text.matchAll(/#([^#\s]+)/g)].map((m) => m[1]!))];
}

function sha256File(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function files(r: ReleaseJson, dir: string): Pack["files"] {
  const out: Pack["files"] = [{ role: "video", path: r.video, sha256: r.sha256 }];
  if (r.thumbnail && fs.existsSync(path.join(dir, r.thumbnail))) {
    out.push({ role: "cover", path: r.thumbnail, sha256: sha256File(path.join(dir, r.thumbnail)) });
  }
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir).sort()) {
      if (f.endsWith(".srt")) out.push({ role: "subtitle", path: f, sha256: sha256File(path.join(dir, f)) });
    }
  }
  return out;
}

function upload(r: ReleaseJson, platform: string, block: PlatformBlock): Pack["upload"] {
  const slot = block.slot ?? r.slot;
  if (!slot?.utc || !slot.tz || !slot.home_tz) {
    throw new MfError("E_CONTRACT_INVALID", `release.json has no complete upload slot for ${platform}`, "rebuild the release with `mf release pack --slot ...`");
  }
  const done = (r.uploads ?? []).filter((u) => u.platform === platform).at(-1);
  return {
    planned: slot.utc,
    audience_tz: slot.tz,
    home_tz: slot.home_tz,
    video_id: done?.video_id || null,
    uploaded_at: done?.time ?? null,
  };
}

/** One pack per platform in release.json, each checked against the pack contract. */
export function releaseToPacks(r: ReleaseJson, o: ConvertOptions): Partial<Record<PackPlatform, Pack>> {
  const imported = !!o.importedFrom;
  const youtube = r.platforms.youtube;
  const madeForKids = youtube?.made_for_kids ?? o.madeForKids;
  if (madeForKids === undefined) {
    throw new MfError("E_CONTRACT_INVALID", "made_for_kids is not known (no YouTube block, no channel answer)", "pass --channel so channel.json gives made_for_kids");
  }
  const aiUsed = r.disclosure?.ai_used;
  if (!r.disclosure && !imported) {
    throw new MfError("E_CONTRACT_INVALID", "release.json has no disclosure record", "rebuild the release with the current release tool");
  }
  // An empty text counts as missing (the release tool allows an empty how_made and only warns).
  const reason = r.disclosure?.reason || (imported ? `${NOT_RECORDED}; check the label by hand before any re-upload` : "not given in post.json");
  const howMade = r.disclosure?.how_made || (imported ? NOT_RECORDED : "not given in post.json (add how_made)");
  const out: Partial<Record<PackPlatform, Pack>> = {};
  for (const p of PACK_PLATFORMS) {
    const b = r.platforms[p];
    if (!b) continue;
    const captionOnly = p === "tiktok" || p === "instagram";
    const coverMs = b.cover_timestamp_ms ?? b.thumb_offset_ms;
    const pack: Pack = {
      schema: "pack",
      version: PACK_VERSION,
      platform: p,
      run_id: o.run_id ?? null,
      concept_id: o.concept_id ?? null,
      framework_version: o.framework_version ?? null,
      qa_ref: o.qa_ref ?? null,
      files: files(r, o.releaseDir),
      title: captionOnly ? null : (b.title ?? null),
      description: (captionOnly ? b.caption : b.description) ?? "",
      hashtags: hashtagsOf(b),
      pinned_comment: r.pinned_comment ?? "",
      settings: {
        made_for_kids: madeForKids,
        ...(p === "youtube" && b.category_id ? { category: b.category_id } : {}),
        ai_disclosure: { label_on: aiUsed ?? (imported ? null : false), reason },
        how_made: howMade,
        ...(typeof coverMs === "number" ? { cover_time_s: coverMs / 1000 } : {}),
      },
      licences: licenceList(r, o.inventory),
      upload: upload(r, p, b),
      ...(o.importedFrom ? { imported_from: o.importedFrom } : {}),
    };
    const res = validateContract("pack", pack);
    if (!res.ok) throw new MfError("E_CONTRACT_INVALID", `${p} pack does not match the pack contract: ${res.errors[0]}`, "fix release.json or the converter");
    out[p] = pack;
  }
  return out;
}

export function readReleaseJson(file: string): ReleaseJson {
  if (!fs.existsSync(file)) throw new MfError("E_FILE_NOT_FOUND", `${file} does not exist`, "give a release folder that has release.json");
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8")) as ReleaseJson;
  } catch (err) {
    throw new MfError("E_JSON_PARSE", `${file}: ${(err as Error).message}`, "fix the JSON syntax");
  }
}

/** Writes <dir>/<platform>/pack.json for each pack; returns the paths. Unchanged files are not rewritten. */
export function writePacks(dir: string, packs: Partial<Record<PackPlatform, Pack>>): string[] {
  const written: string[] = [];
  for (const [p, pack] of Object.entries(packs)) {
    const file = path.join(dir, p, "pack.json");
    const text = JSON.stringify(pack, null, 2) + "\n";
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf-8") !== text) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + ".tmp", text);
      fs.renameSync(file + ".tmp", file);
    }
    written.push(file);
  }
  return written;
}
