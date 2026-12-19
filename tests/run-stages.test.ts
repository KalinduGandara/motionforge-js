import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { validateContract } from "../src/contracts/index.js";
import { exitCodeFor } from "../src/core/errors.js";
import { loadState, resumeRun, runDir, startRun, type StageDef } from "../src/run/orchestrator.js";
import { noveltyStage, qaStage } from "../src/run/stages.js";

/** AGE-6 T-005: novelty (FR-003) and qa (FR-006) stages of `mf run make`. */

const AXES_LIVE = { mechanism: "ring-escape", rule: "rotating-gaps", outcome: "escape", look: "atelier-dark", sound: "studio-hits", title_pattern: "can-question" };
const AXES_NEW = { mechanism: "gravity-drop", rule: "timer", outcome: "beat-the-clock", look: "atelier-dark", sound: "studio-hits", title_pattern: "how-many" };

let studio: string;
let channel: string;

function writeScene(concept: Record<string, string>): string {
  const file = path.join(studio, "scene.json");
  const scene = { schema: "scene", version: "0.1.0", type: "gate-drop", params: { gates: 10 }, seed_search: { count: 5 }, format: "9:16", fps: 60, duration_s: 14, theme: "kinetic-atelier", concept };
  fs.writeFileSync(file, JSON.stringify(scene));
  return file;
}

beforeEach(() => {
  studio = fs.mkdtempSync(path.join(os.tmpdir(), "mf-stages-"));
  process.env.MF_STUDIO = studio;
  channel = path.join(studio, "channel");
  fs.mkdirSync(channel);
  fs.writeFileSync(path.join(channel, "channel.json"), JSON.stringify({ id: "test", concept_register: "concepts.jsonl", platforms_file: "platforms.json" }));
  const row = { schema: "concept", version: "0.1.0", concept_id: "c1", scene: "escape-rings", title: "Can 1 Ball Escape 12 Spinning Rings?", status: "live", date: "2026-12-07", axes: AXES_LIVE };
  fs.writeFileSync(path.join(channel, "concepts.jsonl"), JSON.stringify(row) + "\n");
  // The channel's safe box (qa reads it; a change re-runs qa).
  fs.writeFileSync(path.join(channel, "platforms.json"), JSON.stringify({ platforms: { youtube: { safe_zone: { value: { frame: [1080, 1920], x: [200, 880], y: [300, 1200] } } } } }));
});

afterEach(() => {
  delete process.env.MF_STUDIO;
  fs.rmSync(studio, { recursive: true, force: true });
});

const options = () => ({ make: { type: "gate-drop", idea: "test", channel } });

describe("novelty stage (FR-003)", () => {
  it("a distinct concept passes and writes novelty.json", async () => {
    const r = await startRun(writeScene(AXES_NEW), [noveltyStage], { id: "n1", options: options() });
    expect(r.ran).toEqual(["novelty"]);
    const out = JSON.parse(fs.readFileSync(path.join(runDir("n1"), "stages", "novelty", "novelty.json"), "utf-8"));
    expect(out.ok).toBe(true);
  });

  it("a near copy fails with E_GATE_FAILED naming the colliding axes; nothing after it runs", async () => {
    let after = 0;
    const next: StageDef = { name: "render", deps: ["novelty"], inputs: () => ({}), async run() { after++; } };
    const e = await startRun(writeScene(AXES_LIVE), [noveltyStage, next], { id: "n2", options: options() }).catch((x) => x);
    expect(e.code).toBe("E_GATE_FAILED");
    expect(exitCodeFor(e.code)).toBe(3);
    expect(e.message).toMatch(/mechanism|rule|outcome|title_pattern/);
    expect(loadState("n2").stages[0]).toMatchObject({ status: "failed", error: { code: "E_GATE_FAILED" } });
    expect(after).toBe(0);
  });

  // T-010 review: the register is not an input. Adding this Short's own row (as AGENTS.md says to do
  // when it is scheduled) must not make a later resume collide with itself; a concept edit re-checks.
  it("adding the Short's own register row does not re-run the gate; a concept edit does", async () => {
    await startRun(writeScene(AXES_NEW), [noveltyStage], { id: "n3", options: options() });
    fs.appendFileSync(path.join(channel, "concepts.jsonl"), JSON.stringify({ schema: "concept", version: "0.1.0", concept_id: "c2", scene: "gate-drop", title: "Gate drop", status: "scheduled", date: "2026-12-15", axes: AXES_NEW }) + "\n");
    expect((await resumeRun("n3", [noveltyStage])).ran).toEqual([]);

    const sceneFile = path.join(runDir("n3"), "scene.json");
    const scene = JSON.parse(fs.readFileSync(sceneFile, "utf-8"));
    fs.writeFileSync(sceneFile, JSON.stringify({ ...scene, concept: AXES_LIVE }));
    const e = await resumeRun("n3", [noveltyStage]).catch((x) => x);
    expect(e.code).toBe("E_GATE_FAILED");
  });
});

describe("qa stage (FR-006)", () => {
  /** Fake render: a short test clip made with ffmpeg (or any bytes, to make the analysis fail). */
  const fakeRender = (bad = false): StageDef => ({
    name: "render",
    deps: [],
    inputs: () => ({ bad }),
    async run(ctx) {
      const out = path.join(ctx.workDir, "short.mp4");
      if (bad) return fs.writeFileSync(out, "not a video");
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1080x1920:rate=60:duration=2", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", out]);
    },
  });

  it("writes a valid qa.json; failed checks do not fail the stage", async () => {
    const r = await startRun(writeScene(AXES_NEW), [fakeRender(), qaStage], { id: "q1", options: options() });
    expect(r.ran).toEqual(["render", "qa"]);
    const report = JSON.parse(fs.readFileSync(path.join(runDir("q1"), "stages", "qa", "qa.json"), "utf-8"));
    expect(validateContract("qa", report).ok).toBe(true);
    expect(report.run_id).toBe("q1");
    expect(report.checks.some((c: { result: string }) => c.result === "fail")).toBe(true); // a test pattern fails several checks
    expect(loadState("q1").stages.find((s) => s.name === "qa")!.status).toBe("done");
  }, 60_000);

  it("a changed platforms.json (safe box) re-runs qa only", async () => {
    const table = [fakeRender(), qaStage];
    await startRun(writeScene(AXES_NEW), table, { id: "q3", options: options() });
    expect((await resumeRun("q3", table)).ran).toEqual([]);
    fs.writeFileSync(path.join(channel, "platforms.json"), JSON.stringify({ platforms: { youtube: { safe_zone: { value: { frame: [1080, 1920], x: [150, 930], y: [280, 1240] } } } } }));
    expect((await resumeRun("q3", table)).ran).toEqual(["qa"]);
  }, 60_000);

  it("an analysis error fails the stage", async () => {
    const e = await startRun(writeScene(AXES_NEW), [fakeRender(true), qaStage], { id: "q2", options: options() }).catch((x) => x);
    expect(e.code).toBeDefined();
    expect(loadState("q2").stages.find((s) => s.name === "qa")!.status).toBe("failed");
  }, 60_000);
});
