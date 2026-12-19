import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { exitCodeFor, MfError } from "../src/core/errors.js";
import { auditGaps, beginRun, loadState, readAudit, resumeRun, runDir, startRun, type StageDef } from "../src/run/orchestrator.js";

/**
 * AGE-6 T-003: orchestrator opt-in features for `mf run make`, with a fake stage table:
 * brief (no scene yet, agent stage, working copy scene.json) -> novelty (pause after) -> render.
 */

// A code change is simulated by changing what codeIdentity() returns.
const code = vi.hoisted(() => ({ commit: "c1" as string | null, dirty: null as string | null }));
vi.mock("../src/run/hash.js", async (orig) => ({ ...(await orig<typeof import("../src/run/hash.js")>()), codeIdentity: () => ({ ...code }) }));

const calls: Record<string, number> = {};
const fail = { brief: false };
const count = (n: string) => (calls[n] = (calls[n] ?? 0) + 1);

const MAKE = { type: "gate-drop", idea: "ten gates in eight seconds", channel: "/tmp/ch" };

const TABLE: StageDef[] = [
  {
    name: "brief",
    deps: [],
    needsScene: false,
    agentStage: true,
    workingCopy: { from: "scene.json", to: "scene.json" },
    inputs: (o) => ({ make: o.make, prompt_version: 1 }),
    async run(ctx) {
      count("brief");
      if (fail.brief) throw new MfError("E_BUDGET", "test: budget refused", "test");
      const scene = { schema: "scene", version: "0.1.0", type: ctx.options.make!.type, params: { gates: 10 }, seed_search: { count: 5 }, format: "9:16", fps: 60, duration_s: 20, theme: "kinetic-atelier" };
      fs.writeFileSync(path.join(ctx.workDir, "scene.json"), JSON.stringify(scene, null, 2));
      fs.writeFileSync(path.join(ctx.workDir, "brief.md"), `# ${ctx.options.make!.idea}\n`);
    },
  },
  {
    name: "novelty",
    deps: ["brief"],
    pauseAfter: "brief",
    inputs: (s) => ({ theme: s.theme }),
    async run(ctx) {
      count("novelty");
      fs.writeFileSync(path.join(ctx.workDir, "novelty.json"), JSON.stringify({ theme: ctx.scene.theme }));
    },
  },
  {
    name: "render",
    deps: ["novelty"],
    inputs: (s) => ({ params: s.params }),
    async run(ctx) {
      count("render");
      fs.writeFileSync(path.join(ctx.workDir, "short.txt"), JSON.stringify(ctx.scene.params));
    },
  },
];

/** The table without the brief stage (novelty then has no deps). */
const NO_BRIEF: StageDef[] = [{ ...(TABLE[1] as StageDef), deps: [] } as StageDef, TABLE[2]!];

let studio: string;

beforeEach(() => {
  studio = fs.mkdtempSync(path.join(os.tmpdir(), "mf-make-core-"));
  process.env.MF_STUDIO = studio;
  for (const k of Object.keys(calls)) delete calls[k];
  fail.brief = false;
  code.commit = "c1";
  code.dirty = null;
});

afterEach(() => {
  delete process.env.MF_STUDIO;
  fs.rmSync(studio, { recursive: true, force: true });
});

const rootScene = (id: string) => path.join(runDir(id), "scene.json");
const readScene = (id: string) => JSON.parse(fs.readFileSync(rootScene(id), "utf-8"));
const editScene = (id: string, change: Record<string, unknown>) => fs.writeFileSync(rootScene(id), JSON.stringify({ ...readScene(id), ...change }));

describe("run make core (AGE-6 T-003)", () => {
  // FR-004: the first run stops after novelty (brief not approved); resume approves and finishes; no second pause.
  it("pauses after the brief check stage, resume finishes, a re-run does nothing", async () => {
    const first = await beginRun("p1", TABLE, { options: { make: MAKE } });
    expect(first.ran).toEqual(["brief", "novelty"]);
    expect(first.paused).toEqual({ after: "novelty", approval: "brief" });
    expect(loadState("p1").approvals.brief).toBe(false);
    expect(loadState("p1").stages.find((s) => s.name === "render")!.status).toBe("todo");
    // The working copy is the brief's scene.
    expect(readScene("p1").params).toEqual({ gates: 10 });

    const second = await resumeRun("p1", TABLE);
    expect(second.ran).toEqual(["render"]);
    expect(second.paused).toBeUndefined();
    expect(loadState("p1").approvals.brief).toBe(true);

    const third = await resumeRun("p1", TABLE);
    expect(third.ran).toEqual([]);
    expect(calls).toEqual({ brief: 1, novelty: 1, render: 1 });

    const audit = readAudit("p1");
    expect(auditGaps(audit)).toEqual([]);
    expect(audit.filter((r) => r.event === "pause").length).toBe(1);
    expect(audit.filter((r) => r.event === "run_end").map((r) => r.status)).toEqual(["paused", "done", "done"]);
  });

  // FR-004 (T-010 review): a run that stopped before the pause (here: the brief failed) still pauses
  // after novelty on resume; only a resume that starts with novelty done approves the brief.
  it("a resume after a failure before the pause still pauses", async () => {
    fail.brief = true;
    const e = await beginRun("p0", TABLE, { options: { make: MAKE } }).catch((x) => x);
    expect(e.code).toBe("E_BUDGET");
    fail.brief = false;

    const second = await resumeRun("p0", TABLE);
    expect(second.ran).toEqual(["brief", "novelty"]);
    expect(second.paused).toEqual({ after: "novelty", approval: "brief" });
    expect(loadState("p0").approvals.brief).toBe(false);
    expect(calls.render).toBeUndefined();

    expect((await resumeRun("p0", TABLE)).ran).toEqual(["render"]);
  });

  // FR-004: an edit of the root scene.json during the pause is used by later stages; the brief does not run again
  // and its own output is unchanged; the edit is not overwritten.
  it("uses the user's edit of scene.json and does not re-run the brief", async () => {
    await beginRun("p2", TABLE, { options: { make: MAKE } });
    const briefOut = fs.readFileSync(path.join(runDir("p2"), "stages", "brief", "scene.json"), "utf-8");
    editScene("p2", { theme: "night", params: { gates: 12 } });

    const r = await resumeRun("p2", TABLE);
    expect(r.ran).toEqual(["novelty", "render"]);
    expect(calls.brief).toBe(1);
    expect(fs.readFileSync(path.join(runDir("p2"), "stages", "render", "short.txt"), "utf-8")).toBe('{"gates":12}');
    expect(fs.readFileSync(path.join(runDir("p2"), "stages", "brief", "scene.json"), "utf-8")).toBe(briefOut);
    expect(readScene("p2").theme).toBe("night");
  });

  // Working copy rule: made only when missing; deleting it takes the agent's answer again without a new call.
  it("re-makes a deleted working copy from the stage output without running the stage", async () => {
    await beginRun("p3", TABLE, { options: { make: MAKE } });
    await resumeRun("p3", TABLE);
    fs.rmSync(rootScene("p3"));
    const r = await resumeRun("p3", TABLE);
    expect(r.ran).toEqual([]);
    expect(calls.brief).toBe(1);
    expect(readScene("p3").params).toEqual({ gates: 10 });
  });

  // D2: an agent stage is not re-run after a code change; a normal stage is.
  it("a code change re-runs normal stages but not the agent stage", async () => {
    await beginRun("p4", TABLE, { options: { make: MAKE } });
    await resumeRun("p4", TABLE);
    code.dirty = "edited";
    const r = await resumeRun("p4", TABLE);
    expect(r.ran).toEqual(["novelty", "render"]);
    expect(calls.brief).toBe(1);
  });

  // FR-004: an invalid edit stops with an exit-2 code before any stage runs.
  it("an invalid scene edit fails with an exit-2 code and runs nothing", async () => {
    await beginRun("p5", TABLE, { options: { make: MAKE } });
    const before = { ...calls };

    editScene("p5", { params: { gates: 999 } }); // out of gate-drop's range
    const e1 = await resumeRun("p5", TABLE).catch((e) => e);
    expect(e1).toBeInstanceOf(MfError);
    expect(e1.code).toBe("E_SCENE_PARAM_INVALID");
    expect(exitCodeFor(e1.code)).toBe(2);

    editScene("p5", { params: { gates: 10 }, format: "4:3" }); // not a scene contract value
    const e2 = await resumeRun("p5", TABLE).catch((e) => e);
    expect(e2.code).toBe("E_CONTRACT_INVALID");

    expect(calls).toEqual(before);
    expect(auditGaps(readAudit("p5"))).toEqual([]);
  });

  // NFR-001: start runs need a scene file and never pause; a start run with an out-of-range param is not checked here
  // (the render reports it, as before).
  it("start runs are unchanged: no pause, no param check", async () => {
    const sceneFile = path.join(studio, "scene.json");
    const scene = { schema: "scene", version: "0.1.0", type: "gate-drop", params: { gates: 999 }, seed: 1, format: "9:16", fps: 60, duration_s: 20, theme: "kinetic-atelier" };
    fs.writeFileSync(sceneFile, JSON.stringify(scene));
    const r = await startRun(sceneFile, NO_BRIEF, { id: "s1" }); // novelty has pauseAfter

    expect(r.ran).toEqual(["novelty", "render"]);
    expect(r.paused).toBeUndefined();
  });

  // A stage that needs a scene, with no scene.json and no stage that makes one, is a framework bug.
  it("a scene stage with no scene.json is an internal error", async () => {
    const e = await beginRun("p6", NO_BRIEF, { options: { make: MAKE } }).catch((x) => x);
    expect(e.code).toBe("E_INTERNAL");
    expect(e.message).toContain('stage "novelty" needs scene.json');
  });
});
