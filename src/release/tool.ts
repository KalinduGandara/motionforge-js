/**
 * Runs the Python release tool in place (REL-4): `uv run --project <tool> release <verb> ... --json`.
 * The tool is never copied. Where it is: $MF_RELEASE_TOOL, else the live videos repo next to the
 * studio folder (<studio>/../related/videos/release).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { studioDir } from "../cli/doctor.js";
import { REPO_ROOT } from "../core/env-lock.js";
import { MfError } from "../core/errors.js";
import { loadState, runDir } from "../run/orchestrator.js";
import { loadInventory, readReleaseJson, releaseToPacks, writePacks, type Pack, type PackPlatform } from "./convert.js";

export interface ToolIssue {
  level: "error" | "warn";
  code: string;
  message: string;
  hint: string;
}

export interface ToolResult {
  ok: boolean;
  folder?: string;
  release_json?: string;
  licence?: ToolIssue[];
  platforms?: Record<string, { ok: boolean; issues: ToolIssue[] }>;
  pending?: string[];
  platform?: string;
  video_id?: string;
  error?: { code: string; message: string };
}

export function releaseToolDir(): string {
  return path.resolve(process.env.MF_RELEASE_TOOL ?? path.join(studioDir(), "..", "related", "videos", "release"));
}

export function runReleaseTool(args: string[]): ToolResult {
  const dir = releaseToolDir();
  if (!fs.existsSync(path.join(dir, "pyproject.toml"))) {
    throw new MfError("E_TOOL_MISSING", `no release tool at ${dir}`, "set MF_RELEASE_TOOL to the release/ folder of the videos repo");
  }
  const r = spawnSync("uv", ["run", "--quiet", "--project", dir, "release", ...args, "--json"], { encoding: "utf-8", maxBuffer: 16 * 1024 * 1024 });
  if (r.error) {
    const e = r.error as NodeJS.ErrnoException;
    if (e.code === "ENOENT") throw new MfError("E_TOOL_MISSING", "uv is not found", "install uv (https://docs.astral.sh/uv/) and put it on PATH");
    throw new MfError("E_TOOL_FAILED", `cannot run the release tool: ${e.message}`, "check uv and the tool folder");
  }
  const last = r.stdout.trim().split("\n").at(-1) ?? "";
  let out: ToolResult;
  try {
    out = JSON.parse(last) as ToolResult;
  } catch {
    throw new MfError("E_TOOL_FAILED", `release ${args[0]} gave no JSON (exit ${r.status}): ${(r.stderr || r.stdout).trim().slice(-300)}`, "run the same command without --json to see the error");
  }
  if (r.status === 2 || out.error) {
    const msg = out.error?.message ?? r.stderr.trim();
    const code = out.error?.code === "FileNotFoundError" ? "E_FILE_NOT_FOUND" : "E_USAGE";
    throw new MfError(code, `release ${args[0]}: ${msg}`, "check the paths and options (see `mf release --help`)");
  }
  return out;
}

/** The first error issue of a tool result, for the error message; null when there is none. */
export function firstError(res: ToolResult): ToolIssue | null {
  const all = [...(res.licence ?? []), ...Object.values(res.platforms ?? {}).flatMap((p) => p.issues)];
  return all.find((i) => i.level === "error") ?? null;
}

export function inventoryFile(): string {
  return path.join(REPO_ROOT, "registry", "licences.json");
}

function channelMadeForKids(channelDir: string | undefined): boolean | undefined {
  if (!channelDir) return undefined;
  const f = path.join(channelDir, "channel.json");
  if (!fs.existsSync(f)) return undefined;
  const v = (readJson(f) as { made_for_kids?: unknown }).made_for_kids;
  return typeof v === "boolean" ? v : undefined;
}

export interface RunLink {
  run_id: string | null;
  concept_id: string | null;
  framework_version: string | null;
  qa_ref: string | null;
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch (err) {
    throw new MfError("E_JSON_PARSE", `${file}: ${(err as Error).message}`, "fix the JSON syntax");
  }
}

/**
 * Run fields for a pack, from the run's state.json and its qa stage (when it exists). qa_ref is
 * relative to the studio folder (runs/<id>/stages/qa/qa.json): no machine path in a pack.
 * No --run and no --concept: null, so a rebuild keeps the fields the packs had.
 */
export function runLink(runId: string | undefined, conceptId: string | undefined): RunLink | null {
  if (!runId && !conceptId) return null;
  if (!runId) return { run_id: null, concept_id: conceptId ?? null, framework_version: null, qa_ref: null };
  const st = loadState(runId);
  const rel = path.join("runs", runId, "stages", "qa", "qa.json");
  return { run_id: runId, concept_id: conceptId ?? null, framework_version: st.framework_version, qa_ref: fs.existsSync(path.join(runDir(runId), "stages", "qa", "qa.json")) ? rel : null };
}

/** Existing run fields of a release folder's packs (kept when the packs are made again). */
function existingLink(folder: string): (RunLink & { imported_from?: string; made_for_kids: boolean }) | null {
  for (const p of ["youtube", "tiktok", "instagram", "facebook"]) {
    const f = path.join(folder, p, "pack.json");
    if (!fs.existsSync(f)) continue;
    const pk = readJson(f) as Pack;
    return {
      run_id: pk.run_id,
      concept_id: pk.concept_id,
      framework_version: pk.framework_version,
      qa_ref: pk.qa_ref,
      made_for_kids: pk.settings.made_for_kids,
      ...(pk.imported_from ? { imported_from: pk.imported_from } : {}),
    };
  }
  return null;
}

/**
 * Makes <folder>/<platform>/pack.json from <folder>/release.json.
 * `keep` (done, import): run fields, made_for_kids and imported_from come from the packs already
 * there when `link` is null. A rebuild by `pack` (keep false) is a new pack: never "imported".
 */
export function makePacks(
  folder: string,
  link: RunLink | null,
  opts: { channelDir?: string; importedFrom?: string; keep: boolean }
): { packs: Partial<Record<PackPlatform, Pack>>; files: string[] } {
  const prev = existingLink(folder);
  const fields = link ?? (prev ? { run_id: prev.run_id, concept_id: prev.concept_id, framework_version: prev.framework_version, qa_ref: prev.qa_ref } : null);
  const use = fields ?? { run_id: null, concept_id: null, framework_version: null, qa_ref: null };
  const from = opts.importedFrom ?? (opts.keep ? prev?.imported_from : undefined);
  const kids = channelMadeForKids(opts.channelDir) ?? prev?.made_for_kids;
  const packs = releaseToPacks(readReleaseJson(path.join(folder, "release.json")), {
    releaseDir: folder,
    inventory: loadInventory(inventoryFile()),
    ...use,
    ...(kids !== undefined ? { madeForKids: kids } : {}),
    ...(from ? { importedFrom: from } : {}),
  });
  return { packs, files: writePacks(folder, packs) };
}

export function hasPacks(folder: string): boolean {
  return existingLink(folder) !== null;
}
