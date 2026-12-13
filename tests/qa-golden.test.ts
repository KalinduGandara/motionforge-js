import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { studioDir } from "../src/cli/doctor.js";
import { validateContract } from "../src/contracts/index.js";
import { analyze } from "../src/qa/analyze.js";
import { buildReport } from "../src/qa/checks.js";

/**
 * QUA-2 acceptance (user choice: the golden run only). Runs `qa` on every golden clip that is on
 * this machine: it must finish, give a qa.json that matches the contract, and take under 30 s
 * per 60 s of video. Slow and needs the golden set: MF_SLOW_TESTS=1 only.
 * Manifest: $MF_GOLDEN_MANIFEST, else <workspace>/channels/kinetic-loops/qa/golden-manifest.json
 * (workspace = two folders above the studio folder); clip paths in it are relative to the workspace.
 */

const workspace = () => path.resolve(studioDir(), "..", "..");
const manifestFile = () => process.env.MF_GOLDEN_MANIFEST ?? path.join(workspace(), "channels", "kinetic-loops", "qa", "golden-manifest.json");

describe.runIf(process.env.MF_SLOW_TESTS === "1")("qa v0 on the golden set (QUA-2)", () => {
  let cache: string;
  const saved = process.env.MF_STUDIO;
  // The manifest is found from the real studio folder; the analysis cache goes to a temp folder.
  const clips: { id: string; file: string }[] = [];

  beforeAll(() => {
    const m = JSON.parse(fs.readFileSync(manifestFile(), "utf-8")) as { clips: { id: string; status: string; file: string | null }[] };
    const root = workspace();
    for (const c of m.clips) if (c.status === "ok" && c.file) clips.push({ id: c.id, file: path.join(root, c.file) });
    cache = fs.mkdtempSync(path.join(os.tmpdir(), "mf-qa-"));
    process.env.MF_STUDIO = cache;
  });

  afterAll(() => {
    if (saved === undefined) delete process.env.MF_STUDIO;
    else process.env.MF_STUDIO = saved;
    fs.rmSync(cache, { recursive: true, force: true });
  });

  it("every golden clip: finishes, qa.json matches the contract, < 30 s per 60 s of video", async () => {
    expect(clips.length).toBeGreaterThan(0);
    for (const c of clips) {
      expect(fs.existsSync(c.file), `${c.id}: ${c.file} is missing`).toBe(true);
      const a = await analyze(c.file, undefined, { cache: false });
      const report = buildReport(a);
      const res = validateContract("qa", report);
      expect(res.ok, `${c.id}: ${res.ok ? "" : res.errors.join("; ")}`).toBe(true);
      expect(report.checks.every((x) => x.mode === "advisory")).toBe(true);
      const limit = (30 * (a.probe.duration_s ?? 60)) / 60;
      expect(a.seconds, `${c.id} took ${a.seconds} s for ${a.probe.duration_s} s of video`).toBeLessThan(limit);
    }
  }, 600_000);
});
