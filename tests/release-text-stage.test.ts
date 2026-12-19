import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readUsage } from "../src/agent/call.js";
import { beginRun, resumeRun, runDir, type StageDef } from "../src/run/orchestrator.js";
import { briefStage, buildReleaseTextPrompt, fillPost, HOW_MADE, releaseTextAnswerSchema, releaseTextStage } from "../src/run/agent-stages.js";
import { GOOD_BRIEF, GOOD_TEXT } from "./fixtures/agent/answers.js";

/** AGE-6 T-006: release-text stage (FR-007), with a fake `claude`. */

const FAKE = path.resolve(import.meta.dirname, "fixtures", "agent", "fake-claude.mjs");


/** The 7 inventory records of kind font/sample/music in use today (design D5). */
const ASSETS = ["font:inter", "font:jetbrains-mono", "font:outfit", "font:roboto", "music:midi", "sample:instruments", "sample:sfx"];

let studio: string;
let channel: string;

beforeEach(() => {
  studio = fs.mkdtempSync(path.join(os.tmpdir(), "mf-reltext-"));
  process.env.MF_STUDIO = studio;
  process.env.MF_CLAUDE_BIN = FAKE;
  process.env.FAKE_CLAUDE_COUNTER = path.join(studio, "count");
  process.env.FAKE_CLAUDE_LOG = path.join(studio, "calls.jsonl");
  process.env.FAKE_CLAUDE_ANSWERS = path.join(studio, "answers.json");
  fs.writeFileSync(process.env.FAKE_CLAUDE_ANSWERS, JSON.stringify({ brief: GOOD_BRIEF, release_text: GOOD_TEXT }));
  channel = path.join(studio, "channel");
  fs.mkdirSync(channel);
  fs.writeFileSync(path.join(channel, "channel.json"), JSON.stringify({ id: "test", name: "Test Loops", concept_register: "concepts.jsonl", titles: { target_max_chars: 60 }, youtube: { category_id: "24" }, made_for_kids: false }));
  fs.writeFileSync(path.join(channel, "concepts.jsonl"), "");
});

afterEach(() => {
  for (const k of ["MF_STUDIO", "MF_CLAUDE_BIN", "FAKE_CLAUDE_COUNTER", "FAKE_CLAUDE_LOG", "FAKE_CLAUDE_SCRIPT", "FAKE_CLAUDE_ANSWERS"]) delete process.env[k];
  fs.rmSync(studio, { recursive: true, force: true });
});

const make = (slot?: string) => ({ type: "gate-drop", idea: "10 gates in 8 seconds", channel, ...(slot ? { slot } : {}) });

describe("release-text answer and post.json (FR-007)", () => {
  it("answer schema: hashtags without #, 3-6 of them; titles at most 100 characters; no extra keys", () => {
    const s = releaseTextAnswerSchema();
    expect(s.safeParse(GOOD_TEXT).success).toBe(true);
    expect(s.safeParse({ ...GOOD_TEXT, hashtags: ["#physics", "a", "b"] }).success).toBe(false);
    expect(s.safeParse({ ...GOOD_TEXT, hashtags: ["a", "b", "c", "d", "e", "f", "g"] }).success).toBe(false);
    expect(s.safeParse({ ...GOOD_TEXT, title: "x".repeat(101) }).success).toBe(false);
    // The model cannot set the fields code owns.
    expect(s.safeParse({ ...GOOD_TEXT, ai_used: true }).success).toBe(false);
  });

  // The fixed fields come from code and channel.json, never from the model.
  it("fillPost adds how-made, ai_used false, assets + licence lines, YouTube category and made-for-kids", () => {
    const post = fillPost(GOOD_TEXT, make()) as Record<string, any>;
    expect(post.how_made).toBe(HOW_MADE);
    expect(post.ai_used).toBe(false);
    expect([...post.assets].sort()).toEqual(ASSETS);
    for (const id of ASSETS) expect(post.licences.some((l: string) => l.includes(`(${id})`)), id).toBe(true);
    expect(post.platforms.youtube).toMatchObject({ category_id: "24", made_for_kids: false, title: GOOD_TEXT.youtube.title, tags: GOOD_TEXT.youtube.tags });
    expect(post.description).toContain(HOW_MADE);
    expect(post.platforms.youtube.description).toContain(HOW_MADE);
    expect(post.platforms.tiktok).toEqual({ caption: GOOD_TEXT.tiktok.caption });
    expect(post).not.toHaveProperty("upload_slot");
    expect((fillPost(GOOD_TEXT, make("2026-12-22 12:00")) as Record<string, unknown>).upload_slot).toBe("2026-12-22 12:00");
    // An answer that already has the line does not get it twice.
    const twice = fillPost({ ...GOOD_TEXT, description: `x\n${HOW_MADE}` }, make()) as Record<string, any>;
    expect(twice.description.split(HOW_MADE).length).toBe(2);
  });

  it("prompt holds the brief, the scene params and the title target", () => {
    const brief = "# Brief: Can 1 Ball Pass 10 Gates?\n**Hook (frame 0):** 10 gates. 8 seconds.";
    const p = buildReleaseTextPrompt(make(), brief, { type: "gate-drop", params: { gates: 10, limitSec: 8 } });
    expect(p.split("\n")[0]).toBe("mf stage: release_text");
    expect(p).toContain("10 gates. 8 seconds.");
    expect(p).toContain('"gates":10');
    expect(p).toContain("60 characters");
  });
});

describe("release-text stage (FR-007)", () => {
  const TABLE: StageDef[] = [briefStage, releaseTextStage];

  it("one haiku call writes short_post.json and the post.json working copy; a post.json edit makes no new call", async () => {
    const r = await beginRun("t1", TABLE, { options: { make: make() } });
    expect(r.ran).toEqual(["brief", "release_text"]);
    const out = path.join(runDir("t1"), "stages", "release_text");
    for (const f of ["short_post.json", "answer.json", "prompt.txt"]) expect(fs.existsSync(path.join(out, f)), f).toBe(true);
    const rootPost = path.join(runDir("t1"), "post.json");
    expect(JSON.parse(fs.readFileSync(rootPost, "utf-8")).title).toBe(GOOD_TEXT.title);

    const rows = readUsage();
    expect(rows.map((x) => x.stage)).toEqual(["brief", "release_text"]);
    expect(rows.every((x) => x.run_id === "t1" && x.ok)).toBe(true);
    const calls = fs.readFileSync(process.env.FAKE_CLAUDE_LOG!, "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    expect(calls[1].args.join(" ")).toContain("--model haiku");

    fs.writeFileSync(rootPost, JSON.stringify({ ...JSON.parse(fs.readFileSync(rootPost, "utf-8")), title: "My own title" }));
    expect((await resumeRun("t1", TABLE)).ran).toEqual([]);
    expect(readUsage().length).toBe(2);
    expect(JSON.parse(fs.readFileSync(rootPost, "utf-8")).title).toBe("My own title");
  });

  // T-010 review: the channel file is read before the call, so a bad file fails before a paid call
  // (else the call is logged ok, the stage fails, and resume pays for it again).
  it("a bad channel.json fails the stage before the call", async () => {
    await beginRun("t3", [briefStage], { options: { make: make() } });
    expect(readUsage().length).toBe(1);
    fs.writeFileSync(path.join(channel, "channel.json"), "{ not json");
    const e = await resumeRun("t3", TABLE).catch((x) => x);
    expect(e.code).toBeTruthy();
    expect(readUsage().length).toBe(1);
  });

  // The text depends on the numbers in the scene: a param edit asks for new text (one more call).
  it("a scene param edit runs the release-text call again", async () => {
    await beginRun("t2", TABLE, { options: { make: make() } });
    const sceneFile = path.join(runDir("t2"), "scene.json");
    fs.writeFileSync(sceneFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(sceneFile, "utf-8")), params: { gates: 12, limitSec: 8 } }));
    expect((await resumeRun("t2", TABLE)).ran).toEqual(["release_text"]);
    expect(readUsage().length).toBe(3);
  });
});
