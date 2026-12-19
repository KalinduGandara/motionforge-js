import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CONTRACT_NAMES, contractJsonSchema, validateContract } from "../src/contracts/index.js";

const FIX = path.join(import.meta.dirname, "fixtures", "contracts");
const load = (file: string) => JSON.parse(fs.readFileSync(path.join(FIX, file), "utf-8"));

describe("contracts v0 (P-1)", () => {
  // Acceptance: each schema validates one hand-made example and rejects one bad example.
  it.each(CONTRACT_NAMES)("%s: good example passes, bad example fails", (name) => {
    const good = validateContract(name, load(`${name}.good.json`));
    expect(good.ok, JSON.stringify(good)).toBe(true);
    expect(validateContract(name, load(`${name}.bad.json`)).ok).toBe(false);
  });

  // Acceptance: unknown major version is rejected (and named in the error).
  it.each(CONTRACT_NAMES)("%s: unknown major version is rejected", (name) => {
    const res = validateContract(name, { ...load(`${name}.good.json`), version: "1.0.0" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors[0]).toContain("unknown major version 1");
  });

  // AGE-6: the release_text stage name is accepted (state 0.3.0), and older states still validate.
  it("state: release_text stage accepted; 0.2.0 and 0.3.0 states validate; unknown stage refused", async () => {
    const { STATE_VERSION } = await import("../src/contracts/state.js");
    expect(STATE_VERSION).toBe("0.3.0");
    const good = load("state.good.json");
    const withText = { ...good, version: "0.3.0", stages: [...good.stages, { name: "release_text", status: "todo", outputs: [], attempts: 0 }] };
    expect(validateContract("state", withText).ok).toBe(true);
    expect(validateContract("state", { ...good, version: "0.2.0" }).ok).toBe(true);
    const bad = { ...withText, stages: [...good.stages, { name: "release_txt", status: "todo", outputs: [], attempts: 0 }] };
    expect(validateContract("state", bad).ok).toBe(false);
  });

  it("a file of another contract is rejected by name", () => {
    const res = validateContract("pack", load("scene.good.json"));
    expect(res.ok).toBe(false);
  });

  // Acceptance: `describe scene` output under 1.5k tokens (estimate: 1 token >= 3 characters of JSON).
  it("describe scene stays under 1.5k tokens", () => {
    const out = JSON.stringify(contractJsonSchema("scene"));
    expect(out.length / 3).toBeLessThan(1500);
  });

  // The exported files that Python reads must match the zod schemas.
  it("contracts/*.schema.json are up to date", () => {
    expect(() =>
      execFileSync("npx", ["tsx", "scripts/contracts-export.ts", "--check"], {
        cwd: path.join(import.meta.dirname, ".."),
        stdio: "pipe",
        shell: process.platform === "win32",
      }),
    ).not.toThrow();
  });
});
