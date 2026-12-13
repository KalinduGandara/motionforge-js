/**
 * Agent-call wrapper (AGE-5). Every model call in the pipeline goes through callAgent():
 *   - runs `claude -p` with the Pro login (no API key, no --bare), JSON output and a JSON Schema;
 *   - model, tools, max turns and timeout are set per call;
 *   - checks the budget before every attempt (per-video cap, weekly cap, outside-video cap,
 *     and the 80% weekly stop rule);
 *   - writes one row per attempt to `<studio>/stores/usage.jsonl`, failed attempts included;
 *   - retries once when the answer does not match the schema, or when claude exits 143
 *     (SIGTERM from outside, which leaves no result). A timeout is not retried.
 *
 * Flags checked against the installed CLI (2.1.339, 2026-12-13): --output-format json,
 * --json-schema, --model, --tools, --allowedTools, --no-session-persistence, --max-turns
 * (hidden from --help but accepted). A schema answer takes 2 turns, so maxTurns is at least 2.
 * The prompt goes in on stdin, so it never meets the variadic --tools flag.
 *
 * Budget counts are calls (rows), not tokens: a script cannot read the Pro weekly % (only
 * /usage shows it). The week is the last 7 days, rolling.
 *
 * Calls must run one after another (the orchestrator does): the budget check reads the file
 * and the row is written after the call, so two calls at the same time could both pass.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod/v4";

import { studioDir } from "../cli/doctor.js";
import { USAGE_VERSION, UsageRowSchema } from "../contracts/usage.js";
import { MfError, type ErrorCode } from "../core/errors.js";

export type UsageRow = z.output<typeof UsageRowSchema>;

/** The budget table of AGENTS.md (agent-orchestration plan 3.2, decision 30). */
export const BUDGET = {
  /** Hard cap of calls per video run (3 planned + critic rounds). */
  perVideo: 5,
  /** Calls per week outside video runs (ideas, learn). */
  outsideVideosPerWeek: 2,
  /** All calls per week, at most. */
  perWeek: 17,
  /** Stop new calls when the week reaches this share of perWeek. */
  stopShare: 0.8,
} as const;

const WEEK_MS = 7 * 24 * 3600 * 1000;
const KILL_GRACE_MS = 5000;

export interface AgentCallOptions<S extends z.ZodType> {
  /** What the call is for (brief, review, release_text, ideas, learn). Written as `stage`. */
  stage: string;
  /** The video run this call belongs to; leave out for calls outside videos. */
  runId?: string;
  /** The prompt. Pass file paths, not file contents. */
  prompt: string;
  /** zod v4 schema of the answer; sent to claude as JSON Schema and checked again here. */
  schema: S;
  /** haiku, sonnet or opus (or a full model id). */
  model: string;
  /** Built-in tools the agent may use. Default none. Read-only tools for research calls. */
  tools?: string[];
  /** Default 3 (a schema answer takes 2). */
  maxTurns?: number;
  /** Default 300 s. */
  timeoutS?: number;
  cwd?: string;
  /** Aborted on SIGTERM / SIGINT of the run: the call is killed (E_INTERRUPTED). */
  signal?: AbortSignal;
}

export interface AgentCallResult<T> {
  data: T;
  /** The usage rows this call wrote (2 when it retried). */
  rows: UsageRow[];
}

export function usageFile(): string {
  return path.join(studioDir(), "stores", "usage.jsonl");
}

/** All rows of usage.jsonl. Lines that are not valid rows are skipped (they still are not calls we made). */
export function readUsage(file = usageFile()): UsageRow[] {
  if (!fs.existsSync(file)) return [];
  const rows: UsageRow[] = [];
  for (const line of fs.readFileSync(file, "utf-8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = UsageRowSchema.safeParse(JSON.parse(line));
      if (r.success) rows.push(r.data);
    } catch {
      // a broken line (for example a half-written row after a power loss) is not counted
    }
  }
  return rows;
}

export interface BudgetView {
  week: number;
  weekOutside: number;
  video: number | null;
  stopAt: number;
}

export function budgetView(rows: UsageRow[], runId: string | undefined, now = Date.now()): BudgetView {
  const week = rows.filter((r) => now - Date.parse(r.ts) < WEEK_MS);
  return {
    week: week.length,
    weekOutside: week.filter((r) => !r.run_id).length,
    video: runId ? rows.filter((r) => r.run_id === runId).length : null,
    stopAt: Math.ceil(BUDGET.perWeek * BUDGET.stopShare),
  };
}

/** Throws E_BUDGET or E_LIMIT_NEAR when one more call is not allowed. */
export function checkBudget(runId: string | undefined, rows = readUsage(), now = Date.now()): BudgetView {
  const v = budgetView(rows, runId, now);
  if (v.video !== null && v.video >= BUDGET.perVideo) {
    throw new MfError(
      "E_BUDGET",
      `run ${runId} has used ${v.video} of ${BUDGET.perVideo} agent calls`,
      "finish this video by hand, or start a new run with a simpler brief"
    );
  }
  if (v.video === null && v.weekOutside >= BUDGET.outsideVideosPerWeek) {
    throw new MfError(
      "E_BUDGET",
      `${v.weekOutside} of ${BUDGET.outsideVideosPerWeek} calls outside videos used in the last 7 days`,
      "wait until the oldest of these calls is 7 days old"
    );
  }
  if (v.week >= v.stopAt) {
    throw new MfError(
      "E_LIMIT_NEAR",
      `${v.week} agent calls in the last 7 days; the stop rule is ${v.stopAt} (80% of ${BUDGET.perWeek})`,
      "resume after the weekly reset; check /usage before going on by hand"
    );
  }
  return v;
}

function appendUsage(row: UsageRow): void {
  const file = usageFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(row) + "\n");
}

interface Spawned {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
}

function claudeBin(): string {
  return process.env.MF_CLAUDE_BIN ?? "claude";
}

function runClaude(args: string[], prompt: string, timeoutS: number, cwd: string | undefined, signal?: AbortSignal): Promise<Spawned> {
  return new Promise((resolve, reject) => {
    // Own process group: a timeout or abort kills claude and anything it started (tools, MCP
    // servers). Otherwise a grandchild that holds stdout open keeps "close" from firing.
    const child = spawn(claudeBin(), args, { cwd, stdio: ["pipe", "pipe", "pipe"], detached: true });
    const killGroup = (sig: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, sig);
      } catch {
        // the group is already gone
      }
    };
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let killTimer: NodeJS.Timeout | undefined;
    const stop = () => {
      killGroup("SIGTERM");
      killTimer = setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutS * 1000);
    const onAbort = () => {
      aborted = true;
      stop();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => (stdout += d));
    child.stderr.on("data", (d: string) => (stderr += d));
    child.on("error", (err) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code, sig) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ code, signal: sig, stdout, stderr, timedOut, aborted });
    });
    child.stdin.on("error", () => {}); // claude may exit before reading all of stdin
    child.stdin.end(prompt);
  });
}

/** The fields of claude's `--output-format json` result that we read. */
const ClaudeResult = z.looseObject({
  is_error: z.boolean().optional(),
  subtype: z.string().optional(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  total_cost_usd: z.number().optional(),
  usage: z
    .looseObject({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      cache_creation_input_tokens: z.number().optional(),
      cache_read_input_tokens: z.number().optional(),
    })
    .optional(),
  modelUsage: z.record(z.string(), z.unknown()).optional(),
});
type ClaudeResult = z.output<typeof ClaudeResult>;

type Attempt =
  | { kind: "ok"; data: unknown; out: ClaudeResult }
  | { kind: "retry"; code: ErrorCode; why: string; out?: ClaudeResult }
  | { kind: "fail"; code: ErrorCode; why: string; hint: string; out?: ClaudeResult };

function judge<S extends z.ZodType>(sp: Spawned, schema: S, timeoutS: number, signal?: AbortSignal): Attempt {
  if (sp.aborted || signal?.aborted) return { kind: "fail", code: "E_INTERRUPTED", why: "the run was interrupted during an agent call", hint: "resume the run" };
  if (sp.timedOut) {
    return { kind: "fail", code: "E_AGENT_FAILED", why: `claude did not finish in ${timeoutS} s`, hint: "raise timeoutS for this call, or make the prompt smaller" };
  }
  if (sp.code === 143 || sp.signal === "SIGTERM") {
    return { kind: "retry", code: "E_AGENT_FAILED", why: "claude was stopped by SIGTERM (exit 143) and left no result" };
  }
  let out: ClaudeResult;
  try {
    out = ClaudeResult.parse(JSON.parse(sp.stdout));
  } catch {
    return {
      kind: "fail",
      code: "E_AGENT_FAILED",
      why: `claude exited ${sp.code ?? sp.signal} without a JSON result: ${(sp.stderr || sp.stdout).trim().slice(0, 300)}`,
      hint: "run `claude -p hi` by hand: check the login and the CLI version",
    };
  }
  const schemaSubtype = /structured|schema/i.test(out.subtype ?? "");
  if ((out.is_error || sp.code !== 0) && !schemaSubtype) {
    return {
      kind: "fail",
      code: "E_AGENT_FAILED",
      why: `claude failed (exit ${sp.code}, ${out.subtype ?? "no subtype"}): ${(out.result ?? sp.stderr).trim().slice(0, 300)}`,
      hint: "if it says a usage limit was hit, resume after the reset; else run the call by hand to see the error",
      out,
    };
  }
  if (out.structured_output === undefined) {
    return { kind: "retry", code: "E_AGENT_SCHEMA_FAIL", why: `no structured answer (${out.subtype ?? "no subtype"})`, out };
  }
  const parsed = schema.safeParse(out.structured_output);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    return { kind: "retry", code: "E_AGENT_SCHEMA_FAIL", why: `answer does not match the schema: ${issues.join("; ")}`, out };
  }
  return { kind: "ok", data: parsed.data, out };
}

function modelOf(out: ClaudeResult | undefined, asked: string): string {
  const keys = Object.keys(out?.modelUsage ?? {});
  return keys.length === 1 ? keys[0]! : asked;
}

function tokens(out: ClaudeResult | undefined): Pick<UsageRow, "tokens_in" | "tokens_out"> {
  const u = out?.usage;
  if (!u) return {};
  const tin = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  return {
    tokens_in: Math.round(tin),
    ...(u.output_tokens !== undefined ? { tokens_out: Math.round(u.output_tokens) } : {}),
  };
}

/**
 * JSON Schema for --json-schema. Without the `$schema` key: claude 2.1.339 rejects zod's
 * draft 2020-12 `$schema` URL ("no schema with key or ref"), checked 2026-12-13.
 */
export function cliSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _drop, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}

export async function callAgent<S extends z.ZodType>(o: AgentCallOptions<S>): Promise<AgentCallResult<z.output<S>>> {
  const maxTurns = Math.max(2, o.maxTurns ?? 3);
  const timeoutS = o.timeoutS ?? 300;
  const tools = o.tools ?? [];
  const args = [
    "-p",
    "--model", o.model,
    "--output-format", "json",
    "--json-schema", JSON.stringify(cliSchema(o.schema)),
    "--max-turns", String(maxTurns),
    "--no-session-persistence",
    "--tools", tools.join(","),
    ...(tools.length ? ["--allowedTools", tools.join(",")] : []),
  ];
  const rows: UsageRow[] = [];
  let last: Attempt | undefined;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (o.signal?.aborted) throw new MfError("E_INTERRUPTED", "the run was interrupted before an agent call", "resume the run");
    checkBudget(o.runId);
    const t0 = Date.now();
    let sp: Spawned;
    try {
      sp = await runClaude(args, o.prompt, timeoutS, o.cwd, o.signal);
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      if (e.code === "ENOENT") {
        throw new MfError("E_TOOL_MISSING", `cannot find ${claudeBin()}`, "install Claude Code and log in with the Pro account");
      }
      throw new MfError("E_AGENT_FAILED", `cannot start ${claudeBin()}: ${e.message}`, "check that the program can run (permissions, open files)");
    }
    last = judge(sp, o.schema, timeoutS, o.signal);
    const row = UsageRowSchema.parse({
      schema: "usage",
      version: USAGE_VERSION,
      ts: new Date(t0).toISOString(),
      ...(o.runId ? { run_id: o.runId } : {}),
      stage: o.stage,
      model: modelOf(last.out, o.model),
      duration_s: Math.round((Date.now() - t0) / 100) / 10,
      ...tokens(last.out),
      ok: last.kind === "ok",
      ...(last.kind !== "ok" ? { error_code: last.code } : {}),
      attempt,
      ...(last.out?.total_cost_usd !== undefined ? { cost_usd_est: last.out.total_cost_usd } : {}),
    });
    appendUsage(row);
    rows.push(row);
    if (last.kind === "ok") return { data: last.data as z.output<S>, rows };
    if (last.kind === "fail") throw new MfError(last.code, last.why, last.hint);
  }
  const why = last && last.kind === "retry" ? last.why : "unknown";
  if (last?.kind === "retry" && last.code === "E_AGENT_SCHEMA_FAIL") {
    throw new MfError("E_AGENT_SCHEMA_FAIL", `${o.stage}: ${why} (after 1 retry)`, "make the schema simpler or the prompt clearer; the 2 calls are logged in usage.jsonl");
  }
  throw new MfError("E_AGENT_FAILED", `${o.stage}: ${why} (after 1 retry)`, "check the machine (sleep, memory) and run the stage again");
}
