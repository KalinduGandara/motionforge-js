import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { checkNovelty, loadRegister, loadVocabulary, type Axes, type ConceptRow } from "../src/concept/novelty.js";

/**
 * ANA-2 novelty gate. The register fixture is a copy of channel-manager's
 * channels/kinetic-loops/concepts.jsonl (8 live + scheduled Shorts, tags approved by the user).
 */

const ROOT = path.resolve(import.meta.dirname, "..");
const REGISTER = path.join(ROOT, "tests", "fixtures", "concepts", "kinetic-loops.jsonl");
const vocab = loadVocabulary();
const base = { look: "atelier-dark", sound: "studio-hits" };
const ax = (mechanism: string, rule: string, outcome: string, title_pattern: string): Axes => ({ mechanism, rule, outcome, title_pattern, ...base });

describe("novelty gate (ANA-2)", () => {
  // (1) The register of all 8 live + scheduled Shorts passes the concept contract and the tag list.
  it("register: 8 rows, valid contract and known tags", () => {
    const rows = loadRegister(REGISTER, vocab);
    expect(rows).toHaveLength(8);
    expect(new Set(rows.map((r) => r.scene)).size).toBe(8);
  });

  // (2) 3 planted near-copies fail; 3 distinct ideas pass (each differs on 3+ axes from all recent).
  it("near copies fail, distinct ideas pass", () => {
    const reg = loadRegister(REGISTER, vocab);
    const copies = [
      ax("ring-escape", "rotating-gaps", "escape", "can-question"), // escape-rings with 10 rings: same on all 6
      ax("brick-break", "doubling-vs-fixed", "race-winner", "which-wins"), // block-race, new title only
      ax("gravity-drop", "timer", "beat-the-clock", "how-many"), // gate-drop, new title only
    ];
    for (const c of copies) expect(checkNovelty(c, reg, vocab).ok, JSON.stringify(c)).toBe(false);
    const distinct = [
      ax("pendulum", "chaos-sensitivity", "pattern-reveal", "statement"),
      ax("cell-split", "doubling", "fill-up", "how-many"), // shares only rule with exponential-boss
      ax("slicer", "add-a-side", "shape-reveal", "can-question"), // shares only the title form
    ];
    for (const d of distinct) {
      const r = checkNovelty(d, reg, vocab);
      expect(r.ok, JSON.stringify(r.failures)).toBe(true);
      expect(Math.min(...r.recent.map((m) => m.differ))).toBeGreaterThanOrEqual(3);
    }
  });

  // (3) The failure names the colliding video and axes and suggests axes to change, through the
  // CLI: exit 3, E_GATE_FAILED, the result in data. look/sound (same for every video) come last.
  it("CLI error names the colliding axes and suggests changes", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mf-nov-"));
    const scene = path.join(dir, "scene.json");
    fs.writeFileSync(scene, JSON.stringify({
      schema: "scene", version: "0.1.0", type: "block-race", params: {}, seed: 1, format: "9:16", fps: 60, duration_s: 20, theme: "kinetic-atelier",
      concept: ax("brick-break", "doubling-vs-fixed", "race-winner", "which-wins"),
    }));
    const res = spawnSync("npx", ["tsx", "src/cli/mf.ts", "novelty", "check", scene, "--register", REGISTER, "--json"], { cwd: ROOT, encoding: "utf-8" });
    fs.rmSync(dir, { recursive: true, force: true });
    expect(res.status).toBe(3);
    const env = JSON.parse(res.stdout.trim().split("\n").pop()!);
    expect(env.error.code).toBe("E_GATE_FAILED");
    expect(env.error.message).toContain("yt-DFLOJnzGIgo");
    expect(env.error.message).toContain("same: mechanism, rule, outcome, look, sound");
    expect(env.data.suggestions[0]).toBe("change at least 2 of the colliding axes");
    // block-race and swarm-race both share the outcome, so it is the first axis to change.
    expect(env.data.suggestions[1]).toMatch(/^change outcome \(now race-winner\)/);
    expect(env.data.failures).toHaveLength(2);
    expect(env.data.suggestions.join(" ")).not.toMatch(/change (look|sound)/);
  }, 60_000);

  // (4) Cluster rule: more than 40% of the last 30 with one mechanism fails, once the window has
  // 10 videos; below 10 the share is only reported.
  it("cluster over 40% fails from 10 videos; below 10 it is reported only", () => {
    const rule = ["timer", "speed-ramp", "last-standing", "rotating-gaps", "exact-math", "add-a-side", "chaos-sensitivity", "multiplier-race", "rock-paper-scissors"];
    const outcome = ["escape", "break-all", "survivor", "target-down", "number-reveal", "pattern-reveal", "shape-reveal", "beat-the-clock", "race-winner"];
    const title = ["can-question", "what-question", "why-question", "statement", "pick-a-number", "which-wins", "can-question", "what-question", "why-question"];
    const mech = ["brick-break", "brick-break", "brick-break", "brick-break", "pendulum", "growth", "slicer", "press", "light-optics"];
    const reg: ConceptRow[] = mech.map((m, i) => ({
      concept_id: `c${i}`, scene: `s${i}`, title: `t${i}`, status: "live", date: `2026-11-${String(10 + i).padStart(2, "0")}`,
      axes: ax(m, rule[i]!, outcome[i]!, title[i]!),
    }));
    const cand = ax("brick-break", "doubling", "fill-up", "how-many");
    const full = checkNovelty(cand, reg, vocab); // 5 of 10 = 50%
    expect(full.recent.every((m) => m.differ >= 3)).toBe(true); // no near copy: only the cluster rule
    expect(full.ok).toBe(false);
    expect(full.cluster).toMatchObject({ mechanism: "brick-break", count: 5, window: 10, counted: true });
    expect(full.failures[0]).toMatch(/^cluster: mechanism brick-break would be 5 of the last 10/);

    const short = checkNovelty(cand, reg.slice(1), vocab); // 4 of 9: over 40%, but under 10 videos
    expect(short.cluster).toMatchObject({ count: 4, window: 9, counted: false });
    expect(short.ok).toBe(true);
  });
});
