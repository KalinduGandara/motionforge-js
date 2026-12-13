import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { validateContract } from "../src/contracts/index.js";
import { MfError } from "../src/core/errors.js";
import { releaseToPacks } from "../src/release/convert.js";

/**
 * REL-4 acceptance (user choice: contract + converter). A release.json written by the release
 * tool (copy of the gate-drop week-1 file, plus `assets` and one upload) becomes 4 pack.json
 * objects that pass the pack contract.
 */

const FIXTURE = path.resolve(import.meta.dirname, "fixtures", "release", "release.json");
const read = () => JSON.parse(fs.readFileSync(FIXTURE, "utf-8"));
const INVENTORY = new Map([
  ["font:arial", "OS font licence"],
  ["font:outfit", "OFL-1.1"],
  ["sample:sfx", "Own work"],
  ["sample:instruments", "Own work"],
  ["music:midi", "Public domain"],
]);
const opts = { releaseDir: path.dirname(FIXTURE), inventory: INVENTORY };

describe("release.json -> pack.json (REL-4)", () => {
  it("one valid pack per platform; captions on TikTok/Instagram; upload block from uploads", () => {
    const packs = releaseToPacks(read(), { ...opts, run_id: "r1", framework_version: "fw-1", qa_ref: "runs/r1/stages/qa/qa.json" });
    expect(Object.keys(packs)).toEqual(["youtube", "tiktok", "instagram", "facebook"]);
    for (const p of Object.values(packs)) expect(validateContract("pack", p).ok).toBe(true);

    const yt = packs.youtube!;
    expect(yt.title).toBe("Can 1 Ball Pass 25 Gates in 25 Seconds? ⏱️ #shorts");
    expect(yt.settings).toMatchObject({ made_for_kids: false, category: "28", ai_disclosure: { label_on: false } });
    expect(yt.upload).toMatchObject({ planned: "2026-12-15T17:00+00:00", video_id: "abc123XYZ00", uploaded_at: "2026-12-15T17:05:00+00:00" });
    expect(yt).toMatchObject({ run_id: "r1", framework_version: "fw-1", qa_ref: "runs/r1/stages/qa/qa.json", concept_id: null });
    expect(yt.files).toEqual([{ role: "video", path: "short-final.mp4", sha256: read().sha256 }]);

    const tt = packs.tiktok!;
    expect(tt.title).toBeNull();
    expect(tt.description).toBe(read().platforms.tiktok.caption);
    expect(tt.hashtags).toEqual(["satisfying", "physics", "simulation", "fyp"]);
    expect(tt.settings.cover_time_s).toBe(15);
    expect(tt.upload.video_id).toBeNull();
    expect(packs.instagram!.title).toBeNull();
  });

  // User choice: ids in brackets map to the inventory; other lines stay as id "legacy"; an
  // `assets` id missing from the inventory is listed as such, never dropped.
  it("licences: assets ids, bracketed ids from the inventory, the rest as legacy", () => {
    const lic = releaseToPacks(read(), opts).youtube!.licences;
    expect(lic.map((l) => l.id)).toEqual([
      "font:outfit", "not:in-inventory", "font:arial", "legacy", "sample:sfx", "sample:instruments", "music:midi", "legacy",
    ]);
    expect(lic[1]).toEqual({ id: "not:in-inventory", licence: "not in the inventory" });
    expect(lic[3]!.licence).toContain("HyperFrames overlay");
  });

  // An old file (November pilots) has no disclosure or licences: an import says "not recorded"
  // and leaves the AI label null; the same file without --import is refused.
  it("old file: import marks missing facts 'not recorded'; a normal convert refuses it", () => {
    const old = read();
    delete old.disclosure;
    delete old.licences;
    delete old.assets;
    const packs = releaseToPacks(old, { ...opts, importedFrom: "release.json" });
    for (const p of Object.values(packs)) expect(validateContract("pack", p).ok).toBe(true);
    const yt = packs.youtube!;
    expect(yt.imported_from).toBe("release.json");
    expect(yt.settings.ai_disclosure.label_on).toBeNull();
    expect(yt.settings.how_made).toMatch(/not recorded/);
    expect(yt.licences).toEqual([{ id: "legacy", licence: expect.stringMatching(/not recorded/) }]);

    expect(() => releaseToPacks(old, opts)).toThrow(MfError);
  });
});
