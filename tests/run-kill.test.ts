import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { auditGaps, type AuditRow } from "../src/run/orchestrator.js";

/**
 * AGE-4 B2: kill a run mid-stage, then resume; it must finish with no cleanup by hand.
 * Fake stages: the run is a separate process (fixture), killed with SIGTERM or SIGKILL while
 * the brief stage's subprocess (`sleep 30`) runs. Real render: MF_SLOW_TESTS=1 only (about 1 min).
 */

const ROOT = path.resolve(import.meta.dirname, "..");
const FIXTURE = path.join(ROOT, "tests", "fixtures", "run", "fake-stages.ts");
let studio: string;

beforeEach(() => {
  studio = fs.mkdtempSync(path.join(os.tmpdir(), "mf-kill-"));
  fs.writeFileSync(
    path.join(studio, "scene.json"),
    JSON.stringify({ schema: "scene", version: "0.1.0", type: "escape-rings", params: { rings: 10 }, seed: 61, format: "9:16", fps: 60, duration_s: 20, theme: "kinetic-atelier" })
  );
});

afterEach(() => fs.rmSync(studio, { recursive: true, force: true }));

const runPath = (id: string, ...p: string[]) => path.join(studio, "runs", id, ...p);
const state = (id: string) => JSON.parse(fs.readFileSync(runPath(id, "state.json"), "utf-8"));
const audit = (id: string) => fs.readFileSync(runPath(id, "audit.jsonl"), "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as AuditRow);
const pgidOf = (file: string) => {
  const pgid = (JSON.parse(fs.readFileSync(file, "utf-8")) as { pgid: number }).pgid;
  expect(Number.isInteger(pgid) && pgid > 1).toBe(true);
  return pgid;
};
const groupAlive = (pgid: number) => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitFor(check: () => boolean, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 100));
  }
}

function exitOf(child: ReturnType<typeof spawn>): Promise<{ code: number | null; signal: string | null }> {
  return new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
}

function fake(args: string[], sleep: string) {
  return spawn(process.execPath, ["--import", "tsx", FIXTURE, ...args], {
    cwd: ROOT,
    env: { ...process.env, MF_STUDIO: studio, FAKE_SLEEP: sleep },
    stdio: "ignore",
  });
}

function resumeFake(id: string) {
  return spawnSync(process.execPath, ["--import", "tsx", FIXTURE, "resume", id], { cwd: ROOT, env: { ...process.env, MF_STUDIO: studio, FAKE_SLEEP: "0" } });
}

describe("B2: kill mid-stage, then resume (AGE-4)", () => {
  // SIGTERM: the stage subprocess group is killed, the stage is recorded as failed
  // (E_INTERRUPTED, exit 4), its work folder is removed; resume finishes the run.
  it("SIGTERM mid-stage, then resume finishes", async () => {
    const child = fake(["start", path.join(studio, "scene.json"), "t"], "30");
    const done = exitOf(child);
    await waitFor(() => fs.existsSync(runPath("t", "stages", "brief.tmp", ".pgid")), 20_000);
    const pgid = pgidOf(runPath("t", "stages", "brief.tmp", ".pgid"));
    child.kill("SIGTERM");
    expect((await done).code).toBe(4);
    expect(state("t").stages[1]).toMatchObject({ name: "brief", status: "failed", error: { code: "E_INTERRUPTED" } });
    expect(fs.existsSync(runPath("t", "stages", "brief.tmp"))).toBe(false);
    await waitFor(() => !groupAlive(pgid), 5_000);

    const res = resumeFake("t");
    expect(res.status, String(res.stderr)).toBe(0);
    expect(state("t").stages.map((s: { status: string }) => s.status)).toEqual(["done", "done", "done"]);
    expect(auditGaps(audit("t"))).toEqual([]);
  }, 60_000);

  // SIGKILL (no chance to clean up): state says "running" and the subprocess is left behind.
  // Resume closes the stage in the audit, stops the leftover subprocess and runs the stage again.
  it("SIGKILL mid-stage, then resume finishes", async () => {
    const child = fake(["start", path.join(studio, "scene.json"), "k"], "30");
    const done = exitOf(child);
    await waitFor(() => fs.existsSync(runPath("k", "stages", "brief.tmp", ".pgid")), 20_000);
    const pgid = pgidOf(runPath("k", "stages", "brief.tmp", ".pgid"));
    child.kill("SIGKILL");
    expect((await done).signal).toBe("SIGKILL");
    expect(state("k").stages[1]).toMatchObject({ name: "brief", status: "running" });
    expect(groupAlive(pgid)).toBe(true);

    const res = resumeFake("k");
    expect(res.status, String(res.stderr)).toBe(0);
    expect(groupAlive(pgid)).toBe(false);
    expect(state("k").stages.map((s: { status: string }) => s.status)).toEqual(["done", "done", "done"]);
    expect(fs.existsSync(runPath("k", "stages", "brief.tmp"))).toBe(false);
    expect(auditGaps(audit("k"))).toEqual([]);
  }, 60_000);

  // Real 20 s raw render through `mf run start` (tsx binary, as `npm run mf` uses), SIGTERM
  // after the render has run a few seconds, then `mf run resume`: the run ends with a valid video.
  it.runIf(process.env.MF_SLOW_TESTS === "1")("real render: SIGTERM mid-render, then mf run resume", async () => {
    const tsx = path.join(ROOT, "node_modules", ".bin", "tsx");
    const env = { ...process.env, MF_STUDIO: studio };
    const child = spawn(tsx, ["src/cli/mf.ts", "run", "start", path.join(studio, "scene.json"), "--id", "real", "--raw-only", "--json"], { cwd: ROOT, env, stdio: "ignore" });
    const done = exitOf(child);
    await waitFor(() => fs.existsSync(runPath("real", "stages", "render.tmp", ".pgid")), 30_000);
    const pgid = pgidOf(runPath("real", "stages", "render.tmp", ".pgid"));
    await new Promise((r) => setTimeout(r, 8_000)); // mid-render
    child.kill("SIGTERM");
    expect((await done).code).toBe(4);
    expect(state("real").stages.find((s: { name: string }) => s.name === "render")).toMatchObject({ status: "failed", error: { code: "E_INTERRUPTED" } });
    await waitFor(() => !groupAlive(pgid), 10_000);
    expect(fs.existsSync(runPath("real", "stages", "render.tmp"))).toBe(false);

    const res = spawnSync(tsx, ["src/cli/mf.ts", "run", "resume", "real", "--json"], { cwd: ROOT, env, encoding: "utf-8" });
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(JSON.parse(res.stdout.trim().split("\n").pop()!).data.ran).toEqual(["render"]);
    const mp4 = runPath("real", "stages", "render", "short.mp4");
    const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", mp4], { encoding: "utf-8" });
    expect(Number(probe.stdout)).toBeGreaterThan(10);
    expect(auditGaps(audit("real"))).toEqual([]);
  }, 300_000);
});
