import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readUsage } from "../src/agent/call.js";
import { validateContract } from "../src/contracts/index.js";
import { REPO_ROOT } from "../src/core/env-lock.js";
import { auditGaps, beginRun, loadState, readAudit, resumeRun, runDir, type StageDef } from "../src/run/orchestrator.js";
import { MAKE_STAGES, releaseFolderOf } from "../src/run/make.js";
import { GOOD_BRIEF, GOOD_TEXT } from "./fixtures/agent/answers.js";

/**
 * AGE-6 T-008: `mf run make` end to end (FR-001..FR-009) with a fake claude, a fake render
 * (6 s ffmpeg test clip instead of seed search + render), real qa and the real release tool,
 * on a copy of the real channel files. Skipped when the release tool or uv is missing.
 */

const FAKE = path.resolve(import.meta.dirname, "fixtures", "agent", "fake-claude.mjs");
const WORKSPACE = path.resolve(REPO_ROOT, "..", "..", "..");
const REAL_CHANNEL = path.join(WORKSPACE, "channels", "kinetic-loops");
const TOOL = process.env.MF_RELEASE_TOOL ?? path.join(WORKSPACE, "work", "related", "videos", "release");
const hasUv = (() => {
  try {
    execFileSync("uv", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const ready = fs.existsSync(path.join(TOOL, "pyproject.toml")) && fs.existsSync(path.join(REAL_CHANNEL, "channel.json")) && hasUv;
if (!ready) console.warn(`run-make e2e skipped: needs the release tool (${TOOL}), uv and ${REAL_CHANNEL}`);

// A concept that passes the real register (differs on 3+ axes from each of the last 10).
const BRIEF = { ...GOOD_BRIEF, concept: { mechanism: "pendulum", rule: "chance", outcome: "pattern-reveal", look: "atelier-dark", sound: "studio-hits", title_pattern: "why-question" } };

/** The make table with seed_search + render replaced by a 6 s test clip (no real render in tests). */
const fakeRender: StageDef = {
  name: "render",
  deps: [],
  inputs: (s) => ({ params: s.params }),
  async run(ctx) {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1080x1920:rate=60:duration=6", "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(ctx.workDir, "short.mp4")]);
  },
};
const TABLE = MAKE_STAGES.filter((s) => s.name !== "seed_search").map((s) => (s.name === "render" ? fakeRender : s));

let studio: string;
let channel: string;
const keep: Record<string, string | undefined> = {};
const ENV = ["MF_STUDIO", "MF_CLAUDE_BIN", "FAKE_CLAUDE_COUNTER", "FAKE_CLAUDE_LOG", "FAKE_CLAUDE_ANSWERS", "MF_RELEASE_TOOL"];

beforeAll(() => {
  for (const k of ENV) keep[k] = process.env[k];
  studio = fs.mkdtempSync(path.join(os.tmpdir(), "mf-e2e-"));
  // <tmp>/channels/kinetic-loops + <tmp>/config/repos.local.json, as in the workspace layout.
  channel = path.join(studio, "channels", "kinetic-loops");
  fs.mkdirSync(channel, { recursive: true });
  for (const f of ["channel.json", "platforms.json", "concepts.jsonl"]) fs.copyFileSync(path.join(REAL_CHANNEL, f), path.join(channel, f));
  fs.mkdirSync(path.join(studio, "config"));
  fs.writeFileSync(path.join(studio, "config", "repos.local.json"), JSON.stringify({ repos: { "motionforge-js": REPO_ROOT } }));
  process.env.MF_STUDIO = path.join(studio, "studio");
  process.env.MF_CLAUDE_BIN = FAKE;
  process.env.FAKE_CLAUDE_COUNTER = path.join(studio, "count");
  process.env.FAKE_CLAUDE_LOG = path.join(studio, "calls.jsonl");
  process.env.FAKE_CLAUDE_ANSWERS = path.join(studio, "answers.json");
  process.env.MF_RELEASE_TOOL = TOOL;
  fs.writeFileSync(process.env.FAKE_CLAUDE_ANSWERS, JSON.stringify({ brief: BRIEF, release_text: GOOD_TEXT }));
});

afterAll(() => {
  for (const k of ENV) (keep[k] === undefined ? delete process.env[k] : (process.env[k] = keep[k]));
  fs.rmSync(studio, { recursive: true, force: true });
});

const runRows = (id: string) => readUsage().filter((r) => r.run_id === id);

describe.skipIf(!ready)("mf run make end to end (AGE-6)", () => {
  const id = "e2e";

  it("pauses after the brief check; resume makes 4 valid packs with 2 agent calls; a re-run does nothing", async () => {
    // What makeRun does, with the test table (makeRun's input checks are covered in run-make.test.ts).
    const make = { type: "gate-drop", idea: "10 gates in 8 seconds", channel, slot: "2027-01-05 12:00" };
    const first = await beginRun(id, TABLE, { options: { make }, command: "mf run make" });
    expect(first.ran).toEqual(["brief", "novelty"]);
    expect(first.paused).toEqual({ after: "novelty", approval: "brief" });
    expect(runRows(id).map((r) => r.stage)).toEqual(["brief"]);

    const second = await resumeRun(id, TABLE);
    expect(second.ran).toEqual(["render", "qa", "release_text", "pack"]);
    expect(second.paused).toBeUndefined();

    const pack = JSON.parse(fs.readFileSync(path.join(runDir(id), "stages", "pack", "pack.json"), "utf-8")) as { folder: string; packs: string[]; ok: boolean };
    expect(pack.ok).toBe(true);
    expect(path.dirname(pack.folder)).toBe(path.join(channel, "releases"));
    expect(path.basename(pack.folder)).toBe(`2027-01-05_${id}`);
    expect(pack.packs.length).toBe(4);
    for (const f of pack.packs) {
      const p = JSON.parse(fs.readFileSync(f, "utf-8"));
      const res = validateContract("pack", p);
      expect(res.ok, `${f}: ${JSON.stringify(res)}`).toBe(true);
      expect(p.run_id).toBe(id);
      expect(p.qa_ref).toBe(`runs/${id}/stages/qa/qa.json`);
    }
    // The licence gate ran on the 7 assets (not skipped).
    const release = JSON.parse(fs.readFileSync(path.join(pack.folder, "release.json"), "utf-8"));
    expect(JSON.stringify(release)).not.toContain("LICENCE_GATE_SKIPPED");
    expect(fs.readFileSync(path.join(pack.folder, "UPLOAD.md"), "utf-8")).toContain("font:outfit");
    // Cover times at the middle of the 6 s video.
    const packPost = JSON.parse(fs.readFileSync(path.join(runDir(id), "stages", "pack", `${id}_post.json`), "utf-8"));
    expect(packPost.platforms.tiktok.cover_timestamp_ms).toBe(3000);

    const rows = runRows(id);
    expect(rows.map((r) => r.stage)).toEqual(["brief", "release_text"]);
    expect(rows.every((r) => r.ok)).toBe(true);

    expect((await resumeRun(id, TABLE)).ran).toEqual([]);
    expect(runRows(id).length).toBe(2);
    expect(auditGaps(readAudit(id))).toEqual([]);
  }, 180_000);

  it("a blocked pack (unknown asset in post.json) fails with E_GATE_FAILED; fixing post.json and resuming makes no new call", async () => {
    const postFile = path.join(runDir(id), "post.json");
    const good = fs.readFileSync(postFile, "utf-8");
    const post = JSON.parse(good);
    // An asset id the licence inventory does not know blocks the pack (a long title does not:
    // the release tool cuts it to 100 characters).
    post.assets = [...post.assets, "font:not-a-font"];
    fs.writeFileSync(postFile, JSON.stringify(post));

    const e = await resumeRun(id, TABLE).catch((x) => x);
    expect(e.code).toBe("E_GATE_FAILED");
    expect(e.message).toContain("LICENCE_NOT_IN_INVENTORY");
    // The earlier pack.json is still on disk, but the pack is not done: no folder is shown.
    expect(fs.existsSync(path.join(runDir(id), "stages", "pack", "pack.json"))).toBe(true);
    expect(releaseFolderOf(runDir(id), loadState(id))).toBeNull();

    fs.writeFileSync(postFile, good);
    expect((await resumeRun(id, TABLE)).ran).toEqual(["pack"]);
    expect(runRows(id).length).toBe(2);
    expect(releaseFolderOf(runDir(id), loadState(id))).toBe(path.join(channel, "releases", `2027-01-05_${id}`));
  }, 180_000);

  // T-010 review: without upload_slot in post.json, a rebuild keeps the earlier pack's slot, so the
  // folder (named by the slot date) and its upload records stay the same.
  it("a rebuild without upload_slot keeps the earlier slot and folder", async () => {
    const postFile = path.join(runDir(id), "post.json");
    const post = JSON.parse(fs.readFileSync(postFile, "utf-8"));
    delete post.upload_slot;
    fs.writeFileSync(postFile, JSON.stringify(post));
    expect((await resumeRun(id, TABLE)).ran).toEqual(["pack"]);
    const pack = JSON.parse(fs.readFileSync(path.join(runDir(id), "stages", "pack", "pack.json"), "utf-8"));
    expect(pack.folder).toBe(path.join(channel, "releases", `2027-01-05_${id}`));
    expect(pack.slot).toBe("2027-01-05 12:00");
    expect(fs.readdirSync(path.join(channel, "releases"))).toEqual([`2027-01-05_${id}`]);
  }, 180_000);
});
