import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");

function mf(args: string[], env: Record<string, string> = {}) {
  const res = spawnSync("npx", ["tsx", "src/cli/mf.ts", ...args, "--json"], { cwd: ROOT, encoding: "utf-8", env: { ...process.env, ...env } });
  const lines = res.stdout.trim().split("\n");
  return { status: res.status, lines, env: JSON.parse(lines[lines.length - 1]!) };
}

describe("mf CLI envelope (P-2)", () => {
  // Acceptance: `mf doctor --json` returns ok on a set-up machine (one JSON object, exit 0).
  it("doctor --json is ok", () => {
    const r = mf(["doctor"]);
    expect(r.lines).toHaveLength(1);
    expect(r.status).toBe(0);
    expect(r.env).toMatchObject({ ok: true, error: null });
    expect(r.env.data.checks.length).toBeGreaterThan(5);
  }, 60_000);

  // A failed check gives E_DOCTOR_FAILED, exit 5, and still returns the checks.
  it("doctor fails with exit 5 when the studio folder is missing", () => {
    const r = mf(["doctor"], { MF_STUDIO: path.join(ROOT, "no-such-studio-dir") });
    expect(r.status).toBe(5);
    expect(r.env.error.code).toBe("E_DOCTOR_FAILED");
    expect(r.env.data.checks.find((c: { id: string }) => c.id === "studio").ok).toBe(false);
  }, 60_000);

  // User errors: unknown command and a file that breaks its contract give exit 2 with a code and a hint.
  it("user errors give exit 2 with code and hint", () => {
    const bad = mf(["nosuch"]);
    expect(bad.status).toBe(2);
    expect(bad.env.error.code).toBe("E_USAGE");
    const inv = mf(["contract", "validate", "scene", "tests/fixtures/contracts/scene.bad.json"]);
    expect(inv.status).toBe(2);
    expect(inv.env.error).toMatchObject({ code: "E_CONTRACT_INVALID" });
    expect(inv.env.error.hint.length).toBeGreaterThan(0);
  }, 60_000);

  // P-3: `mf scene list --json` lists every registered scene.
  it("scene list --json lists 24 scenes", () => {
    const r = mf(["scene", "list"]);
    expect(r.status).toBe(0);
    expect(r.env.data.count).toBe(24);
    expect(r.env.data.scenes).toHaveLength(24);
  }, 60_000);
});
