import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod/v4";

import { BUDGET, callAgent, readUsage, usageFile } from "../src/agent/call.js";
import { validateContract } from "../src/contracts/index.js";
import { exitCodeFor, MfError } from "../src/core/errors.js";

/** AGE-5 agent-call wrapper, with a fake `claude` (no real model call). */

const FAKE = path.resolve(import.meta.dirname, "fixtures", "agent", "fake-claude.mjs");
const Answer = z.strictObject({ answer: z.string() });

let studio: string;

beforeEach(() => {
  studio = fs.mkdtempSync(path.join(os.tmpdir(), "mf-agent-"));
  process.env.MF_STUDIO = studio;
  process.env.MF_CLAUDE_BIN = FAKE;
  process.env.FAKE_CLAUDE_COUNTER = path.join(studio, "count");
  process.env.FAKE_CLAUDE_LOG = path.join(studio, "calls.jsonl");
});

afterEach(() => {
  for (const k of ["MF_STUDIO", "MF_CLAUDE_BIN", "FAKE_CLAUDE_COUNTER", "FAKE_CLAUDE_LOG", "FAKE_CLAUDE_SCRIPT"]) delete process.env[k];
  fs.rmSync(studio, { recursive: true, force: true });
});

const call = (runId?: string) =>
  callAgent({ stage: "brief", prompt: "say ok", schema: Answer, model: "haiku", ...(runId ? { runId } : {}) });

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(MfError);
    return (err as MfError).code;
  }
  throw new Error("expected an error");
}

/** Writes n valid usage rows, `hoursAgo` old. */
function seedUsage(n: number, runId: string | undefined, hoursAgo = 1) {
  fs.mkdirSync(path.dirname(usageFile()), { recursive: true });
  const ts = new Date(Date.now() - hoursAgo * 3600 * 1000).toISOString();
  const row = { schema: "usage", version: "0.2.0", ts, stage: "brief", model: "haiku", duration_s: 1, ...(runId ? { run_id: runId } : {}) };
  fs.appendFileSync(usageFile(), Array.from({ length: n }, () => JSON.stringify(row) + "\n").join(""));
}

describe("callAgent (AGE-5)", () => {
  // Plan check: a schema fail returns E_AGENT_SCHEMA_FAIL after exactly 1 retry, and both
  // attempts are logged (each one counts against the budget). The flags sent are the verified ones.
  it("schema fail: one retry, then E_AGENT_SCHEMA_FAIL; both attempts logged", async () => {
    process.env.FAKE_CLAUDE_SCRIPT = "bad";
    expect(await codeOf(call("run-a"))).toBe("E_AGENT_SCHEMA_FAIL");
    expect(exitCodeFor("E_AGENT_SCHEMA_FAIL")).toBe(5);

    const rows = readUsage();
    expect(rows.map((r) => [r.attempt, r.ok, r.error_code])).toEqual([
      [1, false, "E_AGENT_SCHEMA_FAIL"],
      [2, false, "E_AGENT_SCHEMA_FAIL"],
    ]);
    for (const line of fs.readFileSync(usageFile(), "utf-8").trim().split("\n")) {
      expect(validateContract("usage", JSON.parse(line)).ok).toBe(true);
    }

    const sent = JSON.parse(fs.readFileSync(process.env.FAKE_CLAUDE_LOG!, "utf-8").split("\n")[0]!);
    expect(sent.stdin).toBe("say ok");
    expect(sent.args).toEqual(expect.arrayContaining(["-p", "--json-schema", "--no-session-persistence", "--tools"]));
    expect(sent.args).not.toContain("--bare");
    const schemaArg = JSON.parse(sent.args[sent.args.indexOf("--json-schema") + 1]);
    expect(schemaArg).not.toHaveProperty("$schema"); // the real CLI rejects zod's $schema URL
    expect(schemaArg).toMatchObject({ type: "object", required: ["answer"] });

    // a bad answer followed by a good one succeeds on the retry
    fs.rmSync(process.env.FAKE_CLAUDE_COUNTER!);
    process.env.FAKE_CLAUDE_SCRIPT = "bad,ok";
    const res = await call("run-b");
    expect(res.data).toEqual({ answer: "ok" });
    expect(res.rows.map((r) => r.ok)).toEqual([false, true]);
    expect(res.rows[1]).toMatchObject({ model: "claude-haiku-5-5", tokens_in: 102, tokens_out: 10, attempt: 2 });
  });

  // Plan check: exit 143 (SIGTERM from outside, no result) is retried once.
  it("exit 143: retried once; twice in a row is E_AGENT_FAILED", async () => {
    process.env.FAKE_CLAUDE_SCRIPT = "143,ok";
    const res = await call("run-a");
    expect(res.data).toEqual({ answer: "ok" });
    expect(res.rows.map((r) => [r.ok, r.error_code])).toEqual([[false, "E_AGENT_FAILED"], [true, undefined]]);

    fs.rmSync(process.env.FAKE_CLAUDE_COUNTER!);
    process.env.FAKE_CLAUDE_SCRIPT = "143";
    expect(await codeOf(call("run-b"))).toBe("E_AGENT_FAILED");
    expect(readUsage().filter((r) => r.run_id === "run-b")).toHaveLength(2);
  });

  // Plan check: per-video cap reached returns E_BUDGET (the plan's BUDGET_EXCEEDED), exit 4,
  // before claude is started. Same for the 2 calls per week outside videos.
  it("caps: per-video and outside-video caps give E_BUDGET without calling claude", async () => {
    seedUsage(BUDGET.perVideo, "run-full");
    seedUsage(BUDGET.outsideVideosPerWeek, undefined);
    expect(await codeOf(call("run-full"))).toBe("E_BUDGET");
    expect(await codeOf(call())).toBe("E_BUDGET");
    expect(exitCodeFor("E_BUDGET")).toBe(4);
    expect(fs.existsSync(process.env.FAKE_CLAUDE_LOG!)).toBe(false);
    // another video still has room
    expect((await call("run-new")).data).toEqual({ answer: "ok" });
  });

  // Plan check: 80% of the weekly cap stops new calls with E_LIMIT_NEAR (exit 4).
  // Rows older than 7 days do not count.
  it("weekly stop rule: E_LIMIT_NEAR at 80% of the weekly cap; old rows do not count", async () => {
    const stopAt = Math.ceil(BUDGET.perWeek * BUDGET.stopShare);
    seedUsage(20, "old-run", 8 * 24);
    seedUsage(stopAt - 1, "busy", 2);
    expect((await call("run-x")).data).toEqual({ answer: "ok" }); // call number stopAt
    expect(await codeOf(call("run-y"))).toBe("E_LIMIT_NEAR");
    expect(exitCodeFor("E_LIMIT_NEAR")).toBe(4);
  });
});
