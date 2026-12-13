import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { studioDir } from "../src/cli/doctor.js";
import { DEFECTS, runKit } from "../src/qa/defects.js";

/**
 * QUA-3 acceptance (user choice: the kit run, opt-in). Builds every defect copy of one clean
 * clip (gate-drop from the golden set) and checks that each defect's own check fails on it.
 * A check that already fails on the clean clip counts too, but cannot prove anything; the
 * stored report says which. Slow (about 1 min) and needs the golden set: MF_SLOW_TESTS=1 only.
 * Clip: $MF_QA_CLEAN_CLIP, else <workspace>/work/studio/qa/golden/clips/wk1-gate-drop.mp4.
 */

const clip = () => process.env.MF_QA_CLEAN_CLIP ?? path.join(studioDir(), "qa", "golden", "clips", "wk1-gate-drop.mp4");

describe.runIf(process.env.MF_SLOW_TESTS === "1")("defect-injection kit (QUA-3)", () => {
  let tmp = "";
  const saved = process.env.MF_STUDIO;
  const clean = clip();
  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mf-defects-"));
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.MF_STUDIO;
    else process.env.MF_STUDIO = saved;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("every check fails on its own defect", async () => {
    expect(fs.existsSync(clean), `${clean} is missing`).toBe(true);
    process.env.MF_STUDIO = tmp; // analysis cache in the temp folder
    const r = await runKit(clean, path.join(tmp, "defects"));
    for (const d of DEFECTS) {
      // gate-drop is 24 s with audio, so no defect may be skipped here
      for (const [check, t] of Object.entries(r.defects[d.id]!.targets)) {
        expect(t.outcome, `${d.id} -> ${check}`).not.toBe("missed");
        expect(t.outcome, `${d.id} -> ${check}`).not.toBe("skip");
      }
    }
  }, 600_000);
});
