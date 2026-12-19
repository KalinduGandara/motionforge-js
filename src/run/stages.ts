/**
 * Real stages for `mf run` (AGE-4, AGE-6):
 *   seed_search  `mfjs find` when the scene asks for a search; skipped for a fixed seed
 *   render       `mfjs render` with the chosen seed
 *   novelty      concept gate on scene.json against the channel's register (make runs)
 *   qa           advisory qa v0 checks on the render (make runs)
 *   pack         release folder + pack.json per platform with the release tool (make runs)
 * Renders run as subprocesses, never inside a model call (plan 3.1).
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { validateContract } from "../contracts/index.js";
import { checkNovelty, loadRegister, loadVocabulary, registerFromChannel } from "../concept/novelty.js";
import { REPO_ROOT } from "../core/env-lock.js";
import { MfError } from "../core/errors.js";
import { ANALYSIS_VERSION, analyze, probe } from "../qa/analyze.js";
import { buildReport, safeBoxFromPlatforms } from "../qa/checks.js";
import { firstError, makePacks, runLink, runReleaseTool } from "../release/tool.js";
import { fileSha256 } from "./hash.js";
import type { RunOptions, Scene, SceneStageDef, StageContext, StageDef } from "./orchestrator.js";

/** File (in the stage's work folder) holding the process group id of a running subprocess. */
export const PGID_FILE = ".pgid";

/**
 * Run a command in its own process group. On abort the whole group gets SIGTERM (mfjs and the
 * ffmpeg it starts). stdout/stderr go to `logFile`. Rejects on a non-zero exit.
 * The group id is kept in `<log folder>/.pgid` while it runs, so a resume after a hard kill of
 * `mf` can stop a leftover subprocess before the stage runs again (see killLeftover).
 */
/** Process groups started by runProcess that are still running. */
const activeGroups = new Set<number>();

/** SIGKILL every running subprocess group now (second Ctrl-C / SIGTERM). */
export function killAllNow(): void {
  for (const pgid of activeGroups) {
    try {
      process.kill(-pgid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

/** How long a subprocess group gets to exit after SIGTERM before it gets SIGKILL. */
const KILL_GRACE_MS = 5_000;

export function runProcess(cmd: string, args: string[], opts: { cwd: string; logFile: string; signal: AbortSignal }): Promise<void> {
  return new Promise((resolve, reject) => {
    if (opts.signal.aborted) return reject(new Error("aborted before start"));
    const log = fs.openSync(opts.logFile, "a");
    const child = spawn(cmd, args, { cwd: opts.cwd, detached: true, stdio: ["ignore", log, log] });
    const pgidFile = path.join(path.dirname(opts.logFile), PGID_FILE);
    // Group id plus a marker (command and first argument) that killLeftover checks before killing.
    if (child.pid) {
      fs.writeFileSync(pgidFile, JSON.stringify({ pgid: child.pid, marker: [path.basename(cmd), args[0] ?? ""] }));
      activeGroups.add(child.pid);
    }
    let escalate: NodeJS.Timeout | undefined;
    const signalGroup = (sig: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, sig);
      } catch {
        /* already gone */
      }
    };
    const kill = () => {
      signalGroup("SIGTERM");
      escalate = setTimeout(() => signalGroup("SIGKILL"), KILL_GRACE_MS);
    };
    const done = () => {
      opts.signal.removeEventListener("abort", kill);
      if (escalate) clearTimeout(escalate);
      if (child.pid) activeGroups.delete(child.pid);
      fs.rmSync(pgidFile, { force: true });
      fs.closeSync(log);
    };
    opts.signal.addEventListener("abort", kill, { once: true });
    child.on("error", (err) => {
      done();
      reject(new MfError("E_TOOL_MISSING", `cannot start ${cmd}: ${err.message}`, `install ${cmd} and put it on PATH`));
    });
    child.on("exit", (code, sig) => {
      done();
      if (code === 0) resolve();
      else {
        const tail = fs.readFileSync(opts.logFile, "utf-8").trim().split("\n").slice(-3).join(" | ");
        reject(new MfError("E_TOOL_FAILED", `${path.basename(args[1] ?? cmd)} exited with ${sig ?? code}: ${tail}`, `see ${opts.logFile}`));
      }
    });
  });
}

/**
 * Stop a subprocess group left by a hard-killed `mf` (its .pgid file is still in the work folder).
 * The group leader's command line must still contain the recorded marker (after a reboot the id
 * may belong to another process: then nothing is killed). Waits up to 5 s, then sends SIGKILL.
 */
export async function killLeftover(workDir: string): Promise<number | null> {
  const file = path.join(workDir, PGID_FILE);
  if (!fs.existsSync(file)) return null;
  let rec: { pgid: number; marker: string[] };
  try {
    rec = JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch {
    return null;
  }
  const pgid = rec.pgid;
  if (!Number.isInteger(pgid) || pgid <= 1) return null;
  const ps = spawnSync("ps", ["-o", "command=", "-p", String(pgid)], { encoding: "utf-8" });
  if (ps.status !== 0 || !rec.marker.every((m) => ps.stdout.includes(m))) return null;
  const alive = () => {
    try {
      process.kill(-pgid, 0);
      return true;
    } catch {
      return false;
    }
  };
  if (!alive()) return null;
  process.kill(-pgid, "SIGTERM");
  for (let i = 0; i < KILL_GRACE_MS / 100 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
  if (alive()) process.kill(-pgid, "SIGKILL");
  return pgid;
}

const TSX = path.join(REPO_ROOT, "node_modules", ".bin", "tsx");
const MFJS = path.join(REPO_ROOT, "src", "cli.ts");

function setArgs(scene: Scene): string[] {
  return Object.entries(scene.params).flatMap(([k, v]) => ["--set", `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`]);
}

function mfjs(ctx: StageContext, args: string[]): Promise<void> {
  return runProcess(TSX, [MFJS, ...args], { cwd: REPO_ROOT, logFile: path.join(ctx.workDir, "log.txt"), signal: ctx.signal });
}

export const seedSearchStage: StageDef = {
  name: "seed_search",
  deps: [],
  inputs: (s) => ({ type: s.type, params: s.params, seed_search: s.seed_search, duration_s: s.duration_s }),
  skipReason: (s) => (s.seed_search ? null : `fixed seed ${s.seed}`),
  async run(ctx) {
    const s = ctx.scene;
    const args = ["find", s.type, ...setArgs(s), "--candidates", String(s.seed_search!.count), "--duration", String(s.duration_s)];
    if (s.seed_search!.score_weights) {
      const scoreFile = path.join(ctx.workDir, "score.json");
      fs.writeFileSync(scoreFile, JSON.stringify(s.seed_search!.score_weights, null, 2) + "\n");
      args.push("--score", scoreFile);
    }
    const report = path.join(ctx.workDir, "search.json");
    await mfjs(ctx, [...args, "--report", report]);
    const best = (JSON.parse(fs.readFileSync(report, "utf-8")) as { best_seed: number }).best_seed;
    fs.writeFileSync(path.join(ctx.workDir, "seed.json"), JSON.stringify({ seed: best }) + "\n");
  },
};

export const renderStage: StageDef = {
  name: "render",
  deps: ["seed_search"],
  inputs: (s, o) => ({ type: s.type, params: s.params, seed: s.seed ?? null, format: s.format, fps: s.fps, duration_s: s.duration_s, raw_only: o.raw_only ?? false }),
  async run(ctx) {
    const s = ctx.scene;
    const searched = ctx.depDir("seed_search");
    const seed = searched ? (JSON.parse(fs.readFileSync(path.join(searched, "seed.json"), "utf-8")) as { seed: number }).seed : s.seed;
    if (seed === undefined) throw new MfError("E_INTERNAL", "render has no seed (seed_search gave none)", "this is a framework bug");
    const args = ["render", s.type, ...setArgs(s), "--seed", String(seed), "--aspect", s.format, "--fps", String(s.fps), "--duration", String(s.duration_s)];
    if (ctx.options.raw_only) args.push("--raw-only");
    await mfjs(ctx, [...args, "-o", path.join(ctx.workDir, "short.mp4")]);
  },
};

export const RUN_STAGES: StageDef[] = [seedSearchStage, renderStage];

/** Files of the channel folder a make run reads. */
export function channelFiles(o: RunOptions): { channel: string; register: string; platforms: string } {
  if (!o.make) throw new MfError("E_INTERNAL", "this stage runs only in a make run (it needs the channel folder)", "this is a framework bug");
  const channel = path.join(o.make.channel, "channel.json");
  let platformsFile = "platforms.json";
  try {
    const j = JSON.parse(fs.readFileSync(channel, "utf-8")) as { platforms_file?: unknown };
    if (typeof j.platforms_file === "string") platformsFile = j.platforms_file;
  } catch {
    // reported by registerFromChannel below with a clear code
  }
  return { channel, register: registerFromChannel(channel), platforms: path.resolve(o.make.channel, platformsFile) };
}

const shaOrNull = (file: string) => (fs.existsSync(file) ? fileSha256(file) : null);

function readJsonOrNull(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch {
    return null;
  }
}

export const noveltyStage: SceneStageDef = {
  name: "novelty",
  deps: [],
  pauseAfter: "brief",
  // Only the concept: the register is not an input, else this Short's own register row (added by
  // hand when it is scheduled) would make a later resume collide with itself.
  inputs: (s) => ({ concept: s.concept ?? null }),
  async run(ctx) {
    const concept = ctx.scene.concept;
    if (!concept) throw new MfError("E_CONCEPT_MISSING", "scene.json has no \"concept\"", "add concept {mechanism, rule, outcome, look, sound, title_pattern} to the run's scene.json; tags: registry/concept-axes.json");
    const vocab = loadVocabulary();
    const result = checkNovelty(concept, loadRegister(channelFiles(ctx.options).register, vocab), vocab);
    if (!result.ok) throw new MfError("E_GATE_FAILED", `novelty gate: ${result.failures.join("; ")}`, result.suggestions[0] ?? "change the concept in the run's scene.json, then resume");
    fs.writeFileSync(path.join(ctx.workDir, "novelty.json"), JSON.stringify(result, null, 2) + "\n");
  },
};

export const qaStage: SceneStageDef = {
  name: "qa",
  deps: ["render"],
  inputs: (_s, o) => ({ platforms_sha: shaOrNull(channelFiles(o).platforms), analysis_version: ANALYSIS_VERSION }),
  async run(ctx) {
    const video = path.join(ctx.depDir("render") ?? "", "short.mp4");
    const a = await analyze(video, safeBoxFromPlatforms(channelFiles(ctx.options).platforms));
    const report = buildReport(a, { runId: path.basename(ctx.runDir) });
    const res = validateContract("qa", report);
    if (!res.ok) throw new MfError("E_INTERNAL", `qa report does not match the qa contract: ${res.errors[0]}`, "this is a framework bug");
    // Advisory: failed checks are in the report; they never fail the stage (QUA-6 decides gating).
    fs.writeFileSync(path.join(ctx.workDir, "qa.json"), JSON.stringify(report, null, 2) + "\n");
  },
};

/**
 * The pack's copy of post.json: TikTok / Instagram cover times at the middle of the video when
 * the user's post.json has none (FR-008). The user's object is not changed.
 */
export function packPost(post: Record<string, unknown>, durationS: number): Record<string, unknown> {
  const mid = Math.round((durationS * 1000) / 2);
  const out = structuredClone(post) as Record<string, unknown> & { platforms?: Record<string, Record<string, unknown>> };
  const pl = (out.platforms ??= {});
  pl.tiktok = { ...pl.tiktok };
  pl.instagram = { ...pl.instagram };
  pl.tiktok.cover_timestamp_ms ??= mid;
  pl.instagram.thumb_offset_ms ??= mid;
  return out;
}

export const packStage: SceneStageDef = {
  name: "pack",
  deps: ["render", "qa", "release_text"],
  // The user's post.json (working copy) and the channel files the release tool reads.
  inputs: (_s, o, runDir) => ({
    post_sha: shaOrNull(path.join(runDir, "post.json")),
    channel_sha: shaOrNull(channelFiles(o).channel),
    platforms_sha: shaOrNull(channelFiles(o).platforms),
  }),
  async run(ctx) {
    const make = ctx.options.make!;
    const runId = path.basename(ctx.runDir);
    const postFile = path.join(ctx.runDir, "post.json");
    if (!fs.existsSync(postFile)) throw new MfError("E_FILE_NOT_FOUND", `${postFile} does not exist`, "delete it only to take the release-text answer again; resume makes it from stages/release_text/short_post.json");
    let post: Record<string, unknown>;
    try {
      post = JSON.parse(fs.readFileSync(postFile, "utf-8"));
    } catch (err) {
      throw new MfError("E_JSON_PARSE", `${postFile}: ${(err as Error).message}`, "fix the JSON syntax, then resume");
    }
    const rendered = path.join(ctx.depDir("render") ?? "", "short.mp4");
    const duration = (await probe(rendered)).duration_s;
    if (!duration) throw new MfError("E_TOOL_FAILED", `no duration for ${rendered}`, "check the render output");
    // The release tool reads <stem>_post.json next to <stem>.mp4. It resolves symlinks, so use a
    // hard link (a copy only across disks).
    const video = path.join(ctx.workDir, `${runId}.mp4`);
    try {
      fs.linkSync(rendered, video);
    } catch {
      fs.copyFileSync(rendered, video);
    }
    fs.writeFileSync(path.join(ctx.workDir, `${runId}_post.json`), JSON.stringify(packPost(post, duration), null, 2) + "\n");
    // Without upload_slot the tool takes a slot from today's date, and the folder is named by its
    // date: reuse the earlier pack's slot so a rebuild keeps the folder and its upload records.
    const earlier = readJsonOrNull(path.join(ctx.runDir, "stages", "pack", "pack.json")) as { slot?: string; tz?: string } | null;
    const keepSlot = !post.upload_slot && earlier?.slot ? ["--slot", earlier.slot, ...(earlier.tz ? ["--tz", earlier.tz] : [])] : [];
    // --force: the folder belongs to this run; a rebuild keeps its upload records.
    const res = runReleaseTool(["pack", video, "--channel", make.channel, "--out", path.join(make.channel, "releases"), "--force", ...keepSlot]);
    if (!res.folder) throw new MfError("E_TOOL_FAILED", "the release tool did not name the release folder", "run `mf release pack` by hand to see what happened");
    const { files } = makePacks(res.folder, runLink(runId, undefined), { channelDir: make.channel, keep: false });
    const slot = (readJsonOrNull(path.join(res.folder, "release.json")) as { slot?: { local?: string; tz?: string } } | null)?.slot;
    const slotText = slot?.local ? slot.local.slice(0, 16).replace("T", " ") : null;
    fs.writeFileSync(path.join(ctx.workDir, "pack.json"), JSON.stringify({ folder: res.folder, packs: files, ok: res.ok, slot: slotText, tz: slot?.tz ?? null }, null, 2) + "\n");
    const e = firstError(res);
    if (e) throw new MfError("E_GATE_FAILED", `release pack blocked: ${e.code}: ${e.message}`, e.hint || `fix ${postFile}, then \`mf run resume ${runId}\``);
  },
};