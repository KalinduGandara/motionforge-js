import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { validateContract } from "../src/contracts/index.js";
import { exitCodeFor, MfError } from "../src/core/errors.js";
import { auditGaps, loadState, readAudit, resumeRun, runDir, startRun } from "../src/run/orchestrator.js";
import { calls, FAKE_STAGES } from "./fixtures/run/fake-stages.js";

/** AGE-4 run orchestrator with fake stages, in this process (B1, B6, audit). */

let studio: string;
let sceneFile: string;

const SCENE = {
  schema: "scene",
  version: "0.1.0",
  type: "escape-rings",
  params: { rings: 10 },
  seed: 61,
  format: "9:16",
  fps: 60,
  duration_s: 20,
  theme: "kinetic-atelier",
};

beforeEach(() => {
  studio = fs.mkdtempSync(path.join(os.tmpdir(), "mf-run-"));
  process.env.MF_STUDIO = studio;
  sceneFile = path.join(studio, "scene.json");
  fs.writeFileSync(sceneFile, JSON.stringify(SCENE));
  for (const k of Object.keys(calls)) delete calls[k];
});

afterEach(() => {
  delete process.env.MF_STUDIO;
  delete process.env.FAKE_STOP_AFTER_BRIEF;
  fs.rmSync(studio, { recursive: true, force: true });
});

function editScene(id: string, change: Record<string, unknown>) {
  const file = path.join(runDir(id), "scene.json");
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf-8")), ...change }));
}

describe("run orchestrator (AGE-4)", () => {
  // B1: a re-run of a finished run runs 0 stages (hash cache hit 100%). A changed scene field
  // re-runs only the stages that read it (and, when outputs change, the stages after them).
  it("B1: re-run skips every stage; a change re-runs only what it touches", async () => {
    const first = await startRun(sceneFile, FAKE_STAGES, { id: "b1" });
    expect(first.ran).toEqual(["idea", "brief", "novelty"]);

    const again = await resumeRun("b1", FAKE_STAGES);
    expect(again.ran).toEqual([]);
    expect(calls).toEqual({ idea: 1, brief: 1, novelty: 1 });

    editScene("b1", { theme: "night" }); // only novelty reads theme
    expect((await resumeRun("b1", FAKE_STAGES)).ran).toEqual(["novelty"]);

    editScene("b1", { params: { rings: 8 } }); // brief reads params; its output changes, so novelty runs too
    expect((await resumeRun("b1", FAKE_STAGES)).ran).toEqual(["brief", "novelty"]);

    // A deleted output makes that stage run again; same output again, so novelty stays skipped.
    fs.rmSync(path.join(runDir("b1"), "stages", "idea", "idea.json"));
    expect((await resumeRun("b1", FAKE_STAGES)).ran).toEqual(["idea"]);
  });

  // B6: a STOP file halts the run at the next stage boundary with exit 4 (E_STOPPED);
  // after the file is removed, resume runs only the stages that were left.
  it("B6: STOP halts at the next stage boundary; resume finishes after it is removed", async () => {
    const stop = path.join(studio, "runs", "b6", "STOP");
    process.env.FAKE_STOP_AFTER_BRIEF = stop; // brief creates STOP while it runs
    const err = await startRun(sceneFile, FAKE_STAGES, { id: "b6" }).catch((e) => e);
    expect(err).toBeInstanceOf(MfError);
    expect(err.code).toBe("E_STOPPED");
    expect(exitCodeFor(err.code)).toBe(4);
    const st = loadState("b6");
    expect(st.stop).toBe(true);
    expect(st.stages.map((s) => s.status)).toEqual(["done", "done", "todo"]);

    // Still there: stops again before any work.
    await expect(resumeRun("b6", FAKE_STAGES)).rejects.toMatchObject({ code: "E_STOPPED" });

    delete process.env.FAKE_STOP_AFTER_BRIEF;
    fs.rmSync(stop);
    expect((await resumeRun("b6", FAKE_STAGES)).ran).toEqual(["novelty"]);
    expect(loadState("b6").stop).toBe(false);

    // The studio-wide STOP file works the same way.
    fs.writeFileSync(path.join(studio, "STOP"), "");
    editScene("b6", { theme: "night" });
    await expect(resumeRun("b6", FAKE_STAGES)).rejects.toMatchObject({ code: "E_STOPPED" });
  });

  // Run folder: state.json is valid against the state contract, and audit.jsonl has a start
  // and an end row for every stage run (no gaps) across start, skips, STOP and resume.
  it("state is valid and the audit has no gaps", async () => {
    process.env.FAKE_STOP_AFTER_BRIEF = path.join(studio, "runs", "au", "STOP");
    await startRun(sceneFile, FAKE_STAGES, { id: "au" }).catch(() => {});
    delete process.env.FAKE_STOP_AFTER_BRIEF;
    fs.rmSync(path.join(studio, "runs", "au", "STOP"));
    await resumeRun("au", FAKE_STAGES);
    await resumeRun("au", FAKE_STAGES);

    const raw = JSON.parse(fs.readFileSync(path.join(runDir("au"), "state.json"), "utf-8"));
    expect(validateContract("state", raw).ok).toBe(true);
    expect(raw.stages.every((s: { outputs_hash?: string }) => /^[0-9a-f]{64}$/.test(s.outputs_hash ?? ""))).toBe(true);

    const rows = readAudit("au");
    expect(auditGaps(rows)).toEqual([]);
    expect(rows.filter((r) => r.event === "stage_start")).toHaveLength(3);
    expect(rows.filter((r) => r.event === "run_start")).toHaveLength(3);
    expect(rows.filter((r) => r.event === "stop")).toHaveLength(1);
  });
});
