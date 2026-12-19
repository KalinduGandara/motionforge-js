/**
 * Run orchestrator core (AGE-4). One run = one folder `<studio>/runs/<id>/` with:
 *   scene.json    what to make (scene contract); edit it and resume to change the run
 *   options.json  run options (for example raw_only)
 *   state.json    stage table state (state contract); written after every change, atomically
 *   audit.jsonl   append-only log: one row per run start/end and per stage start/end/skip
 *   stages/<name>/  each stage's outputs
 *
 * Rules:
 * - Stages run in table order. Same inputs_hash and unchanged outputs = skip (B1).
 * - A stage writes into stages/<name>.tmp and it is renamed into place only on success, so a
 *   killed stage leaves nothing half-written; resume simply runs it again (B2).
 * - A STOP file (studio folder or run folder) is checked before every stage (B6).
 * - SIGTERM / SIGINT: the running stage is killed, recorded as failed (E_INTERRUPTED), exit 4.
 * - After a hard kill (SIGKILL, power loss) resume repairs state and audit first (see recover()).
 *
 * Opt-in per stage (AGE-6, used by `mf run make`; `mf run start` tables use none of them):
 * - needsScene false: the stage runs before scene.json exists (the brief writes it).
 * - workingCopy: after the stage is done, stages/<name>/<from> is copied to <run>/<to> only if
 *   <to> is missing. The user edits the copy; delete it to take the stage's answer again.
 * - agentStage: the inputs hash leaves out the code identity, so a code change does not repeat a
 *   model call (the stage puts its prompt version and model into its inputs instead).
 * - pauseAfter "brief": in a make run whose brief is not approved yet, the run stops after this
 *   stage (exit 0, status paused). `mf run resume` after the pause approves the brief and goes on;
 *   a resume of a run that stopped earlier still pauses.
 */
import fs from "node:fs";
import path from "node:path";

import { validateContract } from "../contracts/index.js";
import type { SceneSchema } from "../contracts/scene.js";
import { STATE_VERSION, type StateSchema } from "../contracts/state.js";
import type { z } from "zod/v4";
import { MfError, toErrorInfo, type ErrorCode } from "../core/errors.js";
import { resolveSceneParams, SceneParamError } from "../scenes/params.js";
import { getFrameworkVersion } from "../core/framework-version.js";
import { studioDir } from "../cli/doctor.js";
import { canonicalJson, codeIdentity, listFiles, outputsHash, sha256 } from "./hash.js";
import { killAllNow, killLeftover } from "./stages.js";

export type Scene = z.output<typeof SceneSchema>;
export type RunState = z.output<typeof StateSchema>;
export type StageState = RunState["stages"][number];
export type StageName = StageState["name"];

/** What `mf run make` was given (AGE-6). Its presence marks a make run. */
export interface MakeInputs {
  type: string;
  idea: string;
  /** Absolute path of the channel folder (channel.json, platforms.json, concepts.jsonl). */
  channel: string;
  /** Upload time 'YYYY-MM-DD HH:MM' in the channel's time zone. */
  slot?: string;
}

export interface RunOptions {
  /** Skip the HyperFrames finish (faster; tests use it). */
  raw_only?: boolean;
  make?: MakeInputs;
}

export interface StageContext {
  scene: Scene;
  options: RunOptions;
  runDir: string;
  /** Write outputs here (stages/<name>.tmp); renamed to stages/<name>/ on success. */
  workDir: string;
  /** Output folder of a finished dependency (absent if it was skipped). */
  depDir(name: StageName): string | null;
  /** Aborted on SIGTERM / SIGINT; long work must stop when it fires. */
  signal: AbortSignal;
}

/** Context of a stage that runs before scene.json exists. */
export type PreSceneContext = Omit<StageContext, "scene">;

interface StageBase {
  name: StageName;
  deps: StageName[];
  /** Copy stages/<name>/<from> to <run>/<to> after the stage, only if <to> is missing. */
  workingCopy?: { from: string; to: string };
  /** In a make run, stop after this stage until this approval is given (by `mf run resume`). */
  pauseAfter?: "brief";
  /** A model call: the code identity is not part of the inputs hash. */
  agentStage?: boolean;
}

export interface SceneStageDef extends StageBase {
  needsScene?: true;
  /** The part of the scene and options this stage reads; it goes into inputs_hash. */
  inputs(scene: Scene, options: RunOptions, runDir: string): unknown;
  /** A reason to skip the stage for this scene (status "skipped"), or null. */
  skipReason?(scene: Scene, options: RunOptions): string | null;
  run(ctx: StageContext): Promise<void>;
}

export interface PreSceneStageDef extends StageBase {
  needsScene: false;
  inputs(options: RunOptions, runDir: string): unknown;
  run(ctx: PreSceneContext): Promise<void>;
}

export type StageDef = SceneStageDef | PreSceneStageDef;

export interface RunResult {
  id: string;
  dir: string;
  state: RunState;
  /** Stages that ran in this call (not skipped by hash). */
  ran: StageName[];
  /** Set when the run stopped to wait for an approval (`mf run resume` gives it). */
  paused?: { after: StageName; approval: "brief" };
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function runsDir(): string {
  return path.join(studioDir(), "runs");
}

export function runDir(id: string): string {
  return path.join(runsDir(), id);
}

function now(): string {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const pad = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, "0");
  const local = new Date(d.getTime() + off * 60_000).toISOString().slice(0, 19);
  return `${local}${sign}${pad(off / 60)}:${pad(off % 60)}`;
}

function writeJsonAtomic(file: string, data: unknown): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf-8");
  fs.renameSync(tmp, file);
}

function readJson(file: string): unknown {
  if (!fs.existsSync(file)) throw new MfError("E_FILE_NOT_FOUND", `${file} does not exist`, "check the path");
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch (err) {
    throw new MfError("E_JSON_PARSE", `${file}: ${(err as Error).message}`, "fix the JSON syntax");
  }
}

export function loadScene(file: string): Scene {
  const res = validateContract("scene", readJson(file));
  if (!res.ok) throw new MfError("E_CONTRACT_INVALID", `${file}: ${res.errors.length} problem(s)`, res.errors[0]!);
  return res.data as Scene;
}

function saveState(dir: string, state: RunState): void {
  const res = validateContract("state", state);
  if (!res.ok) throw new MfError("E_INTERNAL", `state.json would be invalid: ${res.errors[0]}`, "this is a framework bug");
  writeJsonAtomic(path.join(dir, "state.json"), state);
}

export function loadState(id: string): RunState {
  const dir = runDir(id);
  if (!fs.existsSync(path.join(dir, "state.json"))) {
    throw new MfError("E_RUN_UNKNOWN", `no run "${id}" in ${runsDir()}`, "check the id (folder names in the runs folder) or start it with `mf run start`");
  }
  const res = validateContract("state", readJson(path.join(dir, "state.json")));
  if (!res.ok) throw new MfError("E_CONTRACT_INVALID", `state.json of run "${id}": ${res.errors[0]}`, "fix or delete the run folder");
  return res.data as RunState;
}

export interface AuditRow {
  ts: string;
  run_id: string;
  event: "run_start" | "run_end" | "stage_start" | "stage_end" | "stage_skip" | "stop" | "pause";
  stage?: StageName;
  attempt?: number;
  status?: string;
  inputs_hash?: string;
  outputs_hash?: string;
  reason?: string;
  error?: { code: string; hint: string };
  command?: string;
  pid: number;
}

function audit(dir: string, row: Omit<AuditRow, "ts" | "pid">): void {
  fs.appendFileSync(path.join(dir, "audit.jsonl"), JSON.stringify({ ts: now(), ...row, pid: process.pid }) + "\n", "utf-8");
}

export function readAudit(id: string): AuditRow[] {
  const file = path.join(runDir(id), "audit.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as AuditRow);
}

/** Pairs of stage_start / stage_end that do not match (should be none). */
export function auditGaps(rows: AuditRow[]): string[] {
  const open = new Map<string, AuditRow>();
  const gaps: string[] = [];
  for (const r of rows) {
    if (r.event !== "stage_start" && r.event !== "stage_end") continue;
    const key = `${r.stage}#${r.attempt}`;
    if (r.event === "stage_start") {
      if (open.has(key)) gaps.push(`${key} started twice`);
      open.set(key, r);
    } else if (!open.delete(key)) gaps.push(`${key} ended without a start`);
  }
  for (const key of open.keys()) gaps.push(`${key} has no end`);
  return gaps;
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Lock file with our pid, created atomically ("wx"). A lock of a dead process is stale: it is
 * removed and taken once more. Unlock removes the file only while it still holds our pid.
 */
function lock(dir: string, id: string): () => void {
  const file = path.join(dir, ".lock");
  for (let tryNo = 0; ; tryNo++) {
    try {
      fs.writeFileSync(file, String(process.pid), { encoding: "utf-8", flag: "wx" });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const pid = Number(fs.readFileSync(file, "utf-8").trim());
      if (pidAlive(pid) && pid !== process.pid) {
        throw new MfError("E_RUN_LOCKED", `run "${id}" is being run by process ${pid}`, "wait for it to finish, or stop it (STOP file or kill) and resume");
      }
      if (tryNo > 0) throw new MfError("E_RUN_LOCKED", `could not take the lock of run "${id}"`, "another process took it at the same time; try again");
      fs.rmSync(file, { force: true });
    }
  }
  return () => {
    try {
      if (fs.readFileSync(file, "utf-8").trim() === String(process.pid)) fs.rmSync(file, { force: true });
    } catch {
      /* already gone */
    }
  };
}

function stopFile(dir: string): string | null {
  for (const f of [path.join(studioDir(), "STOP"), path.join(dir, "STOP")]) if (fs.existsSync(f)) return f;
  return null;
}

function checkTable(table: StageDef[]): void {
  const seen = new Set<StageName>();
  for (const s of table) {
    if (seen.has(s.name)) throw new MfError("E_INTERNAL", `stage "${s.name}" is in the table twice`, "fix the stage table");
    for (const d of s.deps) {
      if (!seen.has(d)) throw new MfError("E_INTERNAL", `stage "${s.name}" depends on "${d}", which is not before it`, "fix the stage table order");
    }
    seen.add(s.name);
  }
}

function newState(id: string, table: StageDef[]): RunState {
  const fw = getFrameworkVersion();
  return {
    schema: "state",
    version: STATE_VERSION,
    id,
    created: now(),
    framework_version: `${fw.version}+${fw.commit?.slice(0, 12) ?? "nogit"}${fw.dirty ? "-dirty" : ""}`,
    tool_versions: { node: process.versions.node },
    stages: table.map((s) => ({ name: s.name, status: "todo", outputs: [], attempts: 0 })),
    critic_rounds: 0,
    usage: [],
    stop: false,
    approvals: { brief: false, pack: false },
  };
}

export function defaultRunId(scene: Scene): string {
  const date = now().slice(0, 10);
  return scene.id ?? `${date}_${scene.type}_${scene.seed !== undefined ? `s${scene.seed}` : "search"}`;
}

/** Create the run folder from a scene file, then run it. */
export async function startRun(
  sceneFile: string,
  table: StageDef[],
  opts: { id?: string; options?: RunOptions; command?: string } = {}
): Promise<RunResult> {
  checkTable(table);
  const scene = loadScene(sceneFile);
  const id = opts.id ?? defaultRunId(scene);
  createRun(id, table, opts.options ?? {}, scene);
  return execute(id, table, opts.command ?? "mf run start");
}

/** Create a run folder with no scene yet (a stage of the table writes it), then run it (AGE-6). */
export async function beginRun(id: string, table: StageDef[], opts: { options: RunOptions; command?: string }): Promise<RunResult> {
  checkTable(table);
  createRun(id, table, opts.options, null);
  return execute(id, table, opts.command ?? "mf run make");
}

function createRun(id: string, table: StageDef[], options: RunOptions, scene: Scene | null): void {
  if (!ID_RE.test(id)) throw new MfError("E_USAGE", `run id "${id}" has characters that are not allowed`, "use letters, digits, '.', '_' and '-'");
  const dir = runDir(id);
  if (fs.existsSync(dir)) throw new MfError("E_RUN_EXISTS", `run "${id}" already exists in ${runsDir()}`, `continue it with \`mf run resume ${id}\`, or pass another --id`);
  fs.mkdirSync(path.join(dir, "stages"), { recursive: true });
  if (scene) writeJsonAtomic(path.join(dir, "scene.json"), scene);
  writeJsonAtomic(path.join(dir, "options.json"), options);
  saveState(dir, newState(id, table));
}

/** Continue a run: finished stages with the same hash are skipped. In a make run, resume also approves the brief. */
export async function resumeRun(id: string, table: StageDef[], opts: { command?: string } = {}): Promise<RunResult> {
  checkTable(table);
  loadState(id);
  return execute(id, table, opts.command ?? "mf run resume", { approve: true });
}

/**
 * After a hard kill, state.json and audit.jsonl can disagree (two writes per change). Repair:
 * stop leftover subprocesses and remove every stages/*.tmp; close each attempt that has a
 * stage_start but no stage_end (with the state's status if it got that far, else failed);
 * a stage still "running" in the state becomes failed.
 */
async function recover(dir: string, id: string, state: RunState): Promise<void> {
  const stagesDir = path.join(dir, "stages");
  for (const e of fs.existsSync(stagesDir) ? fs.readdirSync(stagesDir) : []) {
    if (!e.endsWith(".tmp")) continue;
    const tmp = path.join(stagesDir, e);
    const pgid = await killLeftover(tmp);
    if (pgid !== null) audit(dir, { run_id: id, event: "stop", stage: e.slice(0, -4) as StageName, reason: `killed leftover subprocess group ${pgid}` });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const interrupted = { code: "E_INTERRUPTED", hint: "the process was killed; resume runs the stage again" };
  const open = new Map<string, AuditRow>();
  for (const r of readAudit(id)) {
    const key = `${r.stage}#${r.attempt}`;
    if (r.event === "stage_start") open.set(key, r);
    else if (r.event === "stage_end") open.delete(key);
  }
  for (const r of open.values()) {
    const st = state.stages.find((x) => x.name === r.stage);
    const finished = st && st.attempts === r.attempt && (st.status === "done" || st.status === "failed");
    audit(dir, finished
      ? { run_id: id, event: "stage_end", stage: r.stage, attempt: r.attempt, status: st!.status, ...(st!.error ? { error: st!.error } : {}), ...(st!.outputs_hash ? { outputs_hash: st!.outputs_hash } : {}), reason: "end row written on resume" }
      : { run_id: id, event: "stage_end", stage: r.stage, attempt: r.attempt, status: "failed", error: interrupted, reason: "found running on resume" });
  }
  for (const st of state.stages) {
    if (st.status === "running") Object.assign(st, { status: "failed", error: interrupted, ended: now() });
  }
}

/** A make run's scene must also fit its type's param schema (SCE-1 codes, exit 2). */
function checkParams(file: string, scene: Scene): void {
  try {
    resolveSceneParams(scene.type, scene.params);
  } catch (err) {
    if (err instanceof SceneParamError) throw new MfError(err.code, `${file}: ${err.message}`, err.hint);
    throw err;
  }
}

async function execute(id: string, table: StageDef[], command: string, opts: { approve?: boolean } = {}): Promise<RunResult> {
  const dir = runDir(id);
  const unlock = lock(dir, id);
  const ctrl = new AbortController();
  let signalName: string | null = null;
  const onSignal = (sig: NodeJS.Signals) => {
    if (ctrl.signal.aborted) killAllNow(); // second signal: no more waiting
    signalName = sig;
    ctrl.abort();
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
  const ran: StageName[] = [];
  const interruptedError = () =>
    new MfError("E_INTERRUPTED", `run "${id}" stopped by ${signalName}`, `run \`mf run resume ${id}\``);
  try {
    audit(dir, { run_id: id, event: "run_start", command });
    const state = loadState(id);
    const options = readJson(path.join(dir, "options.json")) as RunOptions;
    const sceneFile = path.join(dir, "scene.json");
    const loadRunScene = (): Scene => {
      const s = loadScene(sceneFile);
      if (options.make) checkParams(sceneFile, s);
      return s;
    };
    // A make run has no scene.json until its brief stage is done.
    let scene: Scene | null = options.make && !fs.existsSync(sceneFile) ? null : loadRunScene();
    // Resume approves the brief only once the run has paused: the pause stage was done when it started.
    if (opts.approve && options.make) {
      const gate = table.find((s) => s.pauseAfter === "brief");
      if (gate && state.stages.find((x) => x.name === gate.name)?.status === "done") state.approvals.brief = true;
    }

    // Stages in the table that the state does not have yet (table grew) start as todo.
    for (const s of table) {
      if (!state.stages.some((x) => x.name === s.name)) state.stages.push({ name: s.name, status: "todo", outputs: [], attempts: 0 });
    }
    await recover(dir, id, state);
    state.stop = false;
    saveState(dir, state);

    const code = codeIdentity();
    const outHashes = new Map<StageName, string>();
    /** After a done stage (ran or skipped by hash): working copy, then maybe the pause. */
    const afterDone = (def: StageDef): RunResult["paused"] => {
      if (def.workingCopy) {
        const to = path.join(dir, def.workingCopy.to);
        if (!fs.existsSync(to)) {
          const from = path.join(dir, "stages", def.name, def.workingCopy.from);
          if (!fs.existsSync(from)) throw new MfError("E_INTERNAL", `stage "${def.name}" did not write ${def.workingCopy.from}`, "this is a framework bug");
          fs.copyFileSync(from, `${to}.tmp`);
          fs.renameSync(`${to}.tmp`, to);
          if (def.workingCopy.to === "scene.json") scene = loadRunScene();
        }
      }
      if (def.pauseAfter && options.make && !state.approvals[def.pauseAfter]) {
        audit(dir, { run_id: id, event: "pause", stage: def.name, reason: `waiting for the ${def.pauseAfter} check; run \`mf run resume ${id}\`` });
        return { after: def.name, approval: def.pauseAfter };
      }
      return undefined;
    };
    const pausedResult = (paused: NonNullable<RunResult["paused"]>): RunResult => {
      audit(dir, { run_id: id, event: "run_end", status: "paused" });
      return { id, dir, state, ran, paused };
    };
    for (const def of table) {
      if (ctrl.signal.aborted) throw interruptedError();
      const st = state.stages.find((x) => x.name === def.name)!;

      const stop = stopFile(dir);
      if (stop) {
        state.stop = true;
        saveState(dir, state);
        audit(dir, { run_id: id, event: "stop", stage: def.name, reason: stop });
        throw new MfError("E_STOPPED", `STOP file found before stage "${def.name}": ${stop}`, `delete ${stop}, then \`mf run resume ${id}\``);
      }

      if (def.needsScene !== false && scene === null) {
        throw new MfError("E_INTERNAL", `stage "${def.name}" needs scene.json, but no stage before it made one`, "fix the stage table");
      }
      const deps = Object.fromEntries(def.deps.map((d) => [d, outHashes.get(d) ?? null]));
      const inputs = def.needsScene === false ? def.inputs(options, dir) : def.inputs(scene!, options, dir);
      const inputsHash = sha256(canonicalJson({ stage: def.name, inputs, code: def.agentStage ? null : code, deps }));
      const finalDir = path.join(dir, "stages", def.name);

      const skip = def.needsScene === false ? null : (def.skipReason?.(scene!, options) ?? null);
      if (skip !== null) {
        fs.rmSync(finalDir, { recursive: true, force: true });
        const empty = outputsHash([], dir)!;
        if (st.status !== "skipped" || st.inputs_hash !== inputsHash) {
          Object.assign(st, { status: "skipped", inputs_hash: inputsHash, outputs: [], outputs_hash: empty, error: undefined });
          saveState(dir, state);
          audit(dir, { run_id: id, event: "stage_skip", stage: def.name, inputs_hash: inputsHash, reason: skip });
        }
        outHashes.set(def.name, empty);
        continue;
      }

      if (st.status === "done" && st.inputs_hash === inputsHash && st.outputs_hash && outputsHash(st.outputs, dir) === st.outputs_hash) {
        outHashes.set(def.name, st.outputs_hash);
        audit(dir, { run_id: id, event: "stage_skip", stage: def.name, inputs_hash: inputsHash, outputs_hash: st.outputs_hash, reason: "same inputs, outputs unchanged" });
        const paused = afterDone(def);
        if (paused) return pausedResult(paused);
        continue;
      }

      const workDir = path.join(dir, "stages", `${def.name}.tmp`);
      fs.rmSync(workDir, { recursive: true, force: true });
      fs.mkdirSync(workDir, { recursive: true });
      const attempt = st.attempts + 1;
      Object.assign(st, { status: "running", attempts: attempt, inputs_hash: inputsHash, started: now(), ended: undefined, error: undefined, outputs: [], outputs_hash: undefined });
      saveState(dir, state);
      audit(dir, { run_id: id, event: "stage_start", stage: def.name, attempt, inputs_hash: inputsHash });

      // Everything from here to the end row is inside the try, so every start gets an end.
      try {
        const ctx: PreSceneContext = {
          options,
          runDir: dir,
          workDir,
          signal: ctrl.signal,
          depDir: (name) => {
            const d = path.join(dir, "stages", name);
            return fs.existsSync(d) ? d : null;
          },
        };
        if (def.needsScene === false) await def.run(ctx);
        else await def.run({ ...ctx, scene: scene! });
        if (ctrl.signal.aborted) throw new Error("interrupted");
        fs.rmSync(finalDir, { recursive: true, force: true });
        fs.renameSync(workDir, finalDir);
        const outputs = listFiles(finalDir, dir);
        const oh = outputsHash(outputs, dir)!;
        Object.assign(st, { status: "done", ended: now(), outputs, outputs_hash: oh });
        saveState(dir, state);
        audit(dir, { run_id: id, event: "stage_end", stage: def.name, attempt, status: "done", outputs_hash: oh });
        outHashes.set(def.name, oh);
        ran.push(def.name);
      } catch (err) {
        const info = signalName
          ? { code: "E_INTERRUPTED" as ErrorCode, message: `stage "${def.name}" stopped by ${signalName}`, hint: `run \`mf run resume ${id}\`` }
          : toErrorInfo(err);
        const code2: ErrorCode = info.code === "E_INTERNAL" ? "E_TOOL_FAILED" : info.code;
        const error = { code: code2, hint: info.hint };
        audit(dir, { run_id: id, event: "stage_end", stage: def.name, attempt, status: "failed", error });
        Object.assign(st, { status: "failed", ended: now(), error, outputs: [], outputs_hash: undefined });
        saveState(dir, state);
        fs.rmSync(workDir, { recursive: true, force: true });
        throw new MfError(code2, signalName ? info.message : `stage "${def.name}" failed: ${info.message}`, info.hint);
      }
      if (ctrl.signal.aborted) throw interruptedError();
      const paused = afterDone(def);
      if (paused) return pausedResult(paused);
    }
    if (ctrl.signal.aborted) throw interruptedError();
    audit(dir, { run_id: id, event: "run_end", status: "done" });
    return { id, dir, state, ran };
  } catch (err) {
    const info = toErrorInfo(err);
    audit(dir, { run_id: id, event: "run_end", status: "failed", error: { code: info.code, hint: info.hint } });
    throw err;
  } finally {
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
    unlock();
  }
}
