import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readUsage, usageFile } from "../src/agent/call.js";
import { validateContract } from "../src/contracts/index.js";
import { loadVocabulary } from "../src/concept/novelty.js";
import { beginRun, loadState, runDir } from "../src/run/orchestrator.js";
import { briefAnswerSchema, briefStage, buildBriefPrompt, paramAnswerSchema, sceneFromBrief } from "../src/run/agent-stages.js";

/** AGE-6 T-004: brief stage (FR-002), with a fake `claude`. */

const FAKE = path.resolve(import.meta.dirname, "fixtures", "agent", "fake-claude.mjs");

export const GOOD_BRIEF = {
  hook: "10 gates. 8 seconds. Can it?",
  beats: ["Ball drops at 0 s; first gate hit at 0.4 s", "Misses push it back up", "Last gate with 0.6 s left"],
  payoff: "MADE IT with 0.6 s to spare",
  title_idea: "Can 1 Ball Pass 10 Gates in 8 Seconds?",
  params: { gates: 10, limitSec: 8 },
  duration_s: 14,
  seed_candidates: 30,
  concept: { mechanism: "gravity-drop", rule: "timer", outcome: "beat-the-clock", look: "atelier-dark", sound: "foley-kalimba", title_pattern: "how-many" },
};

const MAKE = { type: "gate-drop", idea: "10 gates in 8 seconds, a much faster gate drop", channel: "" };

let studio: string;

/** A channel folder with `n` register rows, dated one per day from 2026-11-01 (row i titled "Video i"). */
function makeChannel(n: number): string {
  const dir = path.join(studio, "channel");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "channel.json"), JSON.stringify({ id: "test", name: "Test", concept_register: "concepts.jsonl", titles: { target_max_chars: 60 } }));
  const rows = Array.from({ length: n }, (_, i) => ({
    schema: "concept", version: "0.1.0", concept_id: `c${i}`, scene: "escape-rings", title: `Video ${i}`, status: "live",
    date: `2026-11-${String(i + 1).padStart(2, "0")}`,
    axes: { mechanism: "ring-escape", rule: "rotating-gaps", outcome: "escape", look: "atelier-dark", sound: "studio-hits", title_pattern: "can-question" },
  }));
  fs.writeFileSync(path.join(dir, "concepts.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return dir;
}

beforeEach(() => {
  studio = fs.mkdtempSync(path.join(os.tmpdir(), "mf-brief-"));
  process.env.MF_STUDIO = studio;
  process.env.MF_CLAUDE_BIN = FAKE;
  process.env.FAKE_CLAUDE_COUNTER = path.join(studio, "count");
  process.env.FAKE_CLAUDE_LOG = path.join(studio, "calls.jsonl");
  process.env.FAKE_CLAUDE_ANSWERS = path.join(studio, "answers.json");
  fs.writeFileSync(process.env.FAKE_CLAUDE_ANSWERS, JSON.stringify({ brief: GOOD_BRIEF }));
  MAKE.channel = makeChannel(12);
});

afterEach(() => {
  for (const k of ["MF_STUDIO", "MF_CLAUDE_BIN", "FAKE_CLAUDE_COUNTER", "FAKE_CLAUDE_LOG", "FAKE_CLAUDE_SCRIPT", "FAKE_CLAUDE_ANSWERS"]) delete process.env[k];
  fs.rmSync(studio, { recursive: true, force: true });
});

const vocab = () => loadVocabulary();

describe("brief answer schema (FR-002)", () => {
  // The scene's own param ranges are part of the answer schema, so a wrong value is a schema fail.
  it("params follow the scene type's param schema", () => {
    const s = paramAnswerSchema("gate-drop");
    expect(s.safeParse({ gates: 10, limitSec: 8 }).success).toBe(true);
    expect(s.safeParse({}).success).toBe(true); // every param is optional (default = live value)
    expect(s.safeParse({ gates: 999 }).success).toBe(false); // over max 60
    expect(s.safeParse({ gates: 10.5 }).success).toBe(false); // int
    expect(s.safeParse({ speed: 3 }).success).toBe(false); // unknown key
    expect(paramAnswerSchema("exponential-boss").safeParse({ hp: "billion" }).success).toBe(true);
    expect(paramAnswerSchema("exponential-boss").safeParse({ hp: "zillion" }).success).toBe(false);
    // A scene without a param schema takes no params.
    expect(paramAnswerSchema("swarm-race").safeParse({}).success).toBe(true);
    expect(paramAnswerSchema("swarm-race").safeParse({ x: 1 }).success).toBe(false);
  });

  it("concept tags must be in the vocabulary", () => {
    const s = briefAnswerSchema("gate-drop", vocab());
    expect(s.safeParse(GOOD_BRIEF).success).toBe(true);
    expect(s.safeParse({ ...GOOD_BRIEF, concept: { ...GOOD_BRIEF.concept, mechanism: "teleport" } }).success).toBe(false);
  });

  it("the scene made from an answer passes the scene contract (seed search, 9:16, the given type)", () => {
    const scene = sceneFromBrief(GOOD_BRIEF, { ...MAKE }, "2026-12-19_gate-drop");
    const res = validateContract("scene", scene);
    expect(res.ok, JSON.stringify(res)).toBe(true);
    expect(scene).toMatchObject({ id: "2026-12-19_gate-drop", type: "gate-drop", format: "9:16", fps: 60, duration_s: 14, seed_search: { count: 30 }, params: { gates: 10, limitSec: 8 }, concept: GOOD_BRIEF.concept });
    expect(scene).not.toHaveProperty("seed");
  });

  // The agent has no tools, so the facts it needs are in the prompt: params, vocabulary, the last 10 videos.
  it("prompt holds the idea, param help, the vocabulary and the 10 newest register rows", () => {
    const p = buildBriefPrompt({ ...MAKE });
    expect(p.split("\n")[0]).toBe("mf stage: brief");
    expect(p).toContain(MAKE.idea);
    expect(p).toContain("gates (int 5-60, default 25)");
    expect(p).toContain("beat-the-clock");
    for (let i = 2; i < 12; i++) expect(p).toContain(`Video ${i}`); // newest 10 of 12
    expect(p).not.toContain("Video 1 ");
    expect(p).not.toContain("Video 0");
  });
});

describe("brief stage (FR-002)", () => {
  const TABLE = [briefStage];

  it("one sonnet call with no tools writes brief.md, scene.json, the working copy and one usage row", async () => {
    const r = await beginRun("b1", TABLE, { options: { make: { ...MAKE } } });
    expect(r.ran).toEqual(["brief"]);
    const out = path.join(runDir("b1"), "stages", "brief");
    for (const f of ["brief.md", "scene.json", "answer.json", "prompt.txt"]) expect(fs.existsSync(path.join(out, f)), f).toBe(true);
    expect(fs.readFileSync(path.join(out, "brief.md"), "utf-8")).toContain(GOOD_BRIEF.hook);
    expect(JSON.parse(fs.readFileSync(path.join(runDir("b1"), "scene.json"), "utf-8")).params).toEqual(GOOD_BRIEF.params);

    const rows = readUsage();
    expect(rows.length).toBe(1);
    // The row's model is the one claude reports back (the fake reports haiku); the request is checked below.
    expect(rows[0]).toMatchObject({ stage: "brief", run_id: "b1", ok: true });
    const call = JSON.parse(fs.readFileSync(process.env.FAKE_CLAUDE_LOG!, "utf-8").trim());
    expect(call.args.join(" ")).toContain("--model sonnet");
    expect(call.args[call.args.indexOf("--tools") + 1]).toBe("");
  });

  it("a schema fail after the retry fails the stage with E_AGENT_SCHEMA_FAIL", async () => {
    process.env.FAKE_CLAUDE_SCRIPT = "bad";
    const e = await beginRun("b2", TABLE, { options: { make: { ...MAKE } } }).catch((x) => x);
    expect(e.code).toBe("E_AGENT_SCHEMA_FAIL");
    expect(loadState("b2").stages[0]).toMatchObject({ name: "brief", status: "failed", error: { code: "E_AGENT_SCHEMA_FAIL" } });
    expect(readUsage().length).toBe(2);
    expect(fs.existsSync(path.join(runDir("b2"), "scene.json"))).toBe(false);
  });

  it("a budget refusal makes no call", async () => {
    fs.mkdirSync(path.dirname(usageFile()), { recursive: true });
    const row = { schema: "usage", version: "0.2.0", ts: new Date().toISOString(), stage: "brief", model: "sonnet", duration_s: 1, run_id: "other" };
    fs.writeFileSync(usageFile(), Array.from({ length: 14 }, () => JSON.stringify(row)).join("\n") + "\n");
    const e = await beginRun("b3", TABLE, { options: { make: { ...MAKE } } }).catch((x) => x);
    expect(e.code).toBe("E_LIMIT_NEAR");
    expect(fs.existsSync(process.env.FAKE_CLAUDE_COUNTER!)).toBe(false);
  });
});
