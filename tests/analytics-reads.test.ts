import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { analyticsStatus, appendRead, listUploads, loadReads, parsePaste, readsFile, templateText } from "../src/analytics/reads.js";
import { validateContract } from "../src/contracts/index.js";

/**
 * ANA-3 acceptance (user choice: plan checks). A temp channel with one uploaded Short (the gate-drop
 * week-1 YouTube pack, with a video id) and one planned Short with none:
 * (1) template + filled file -> one valid `read` row; (2) the same read twice is refused unless
 * --force; (3) status shows a missing day-3 read and an unrecorded upload, and no read gap once
 * both reads are stored.
 */

const PACK = path.resolve(import.meta.dirname, "fixtures", "analytics", "pack.json");
const UPLOADED = "2026-12-15T17:05:00+00:00";
/** "Now" for paste: after every read below (a read in the future is refused). */
const NOW = new Date("2026-12-30T00:00:00Z");
let dirs: string[] = [];

function channel(): string {
  const ch = fs.mkdtempSync(path.join(os.tmpdir(), "mf-ana3-"));
  dirs.push(ch);
  fs.writeFileSync(path.join(ch, "channel.json"), "{}");
  const put = (release: string, upload: Record<string, unknown>) => {
    const p = JSON.parse(fs.readFileSync(PACK, "utf-8"));
    p.upload = { ...p.upload, ...upload };
    const dir = path.join(ch, "releases", release, "youtube");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "pack.json"), JSON.stringify(p));
  };
  put("a_gate-drop/pack/2026-12-15_short-final", { video_id: "abc123XYZ_0", uploaded_at: UPLOADED });
  put("b_pi-blocks/pack/2026-12-19_short-final", { planned: "2026-12-19T17:00+00:00" });
  return ch;
}

/** The template with the given lines filled in. */
function fill(ch: string, day: 3 | 7, values: Record<string, string>): string {
  const u = listUploads(ch).uploads.find((x) => x.video_id)!;
  return templateText(u, day)
    .split("\n")
    .map((line) => {
      const key = line.split(":")[0]!;
      return key in values && !line.startsWith("#") ? `${key}: ${values[key]}   ${line.slice(line.indexOf("#"))}` : line;
    })
    .join("\n");
}

afterEach(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe("ANA-3 paste routine", () => {
  it("template + filled file give one valid read row", () => {
    const ch = channel();
    // Studio formats: thousands comma, %, m:ss; a hashtag in the note is text, not a comment
    const text = fill(ch, 3, { read_at: "2026-12-18 23:30", views: "1,234", avg_view_pct: "74.5%", avg_view_s: "0:13", viewed_pct: "68", likes: "41", subs_gained: "-1", note: "pinned #shorts comment" });
    appendRead(ch, parsePaste(text, ch, NOW));
    const rows = fs.readFileSync(readsFile(ch), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    expect(rows).toHaveLength(1);
    expect(validateContract("read", rows[0]).ok).toBe(true);
    expect(rows[0]).toMatchObject({
      video_id: "abc123XYZ_0",
      release: "releases/a_gate-drop/pack/2026-12-15_short-final",
      day: 3,
      read_at: "2026-12-18T18:00:00.000Z", // 23:30 in the fixture pack's home_tz, Asia/Colombo (+05:30)
      age_h: 72.9,
      views: 1234,
      avg_view_pct: 74.5,
      avg_view_s: 13,
      viewed_pct: 68,
      likes: 41,
      comments: null, // blank stays null, never 0
      subs_gained: -1,
      note: "pinned #shorts comment",
    });
  });

  it("refuses the same read twice unless --force; the new row then wins", () => {
    const ch = channel();
    appendRead(ch, parsePaste(fill(ch, 3, { read_at: "2026-12-18 23:30", views: "100" }), ch, NOW));
    const again = parsePaste(fill(ch, 3, { read_at: "2026-12-19 08:00", views: "150" }), ch, NOW);
    expect(() => appendRead(ch, again)).toThrow(expect.objectContaining({ code: "E_READ_EXISTS" }));
    appendRead(ch, again, true);
    expect(loadReads(ch).map((r) => r.views)).toEqual([150]);
  });

  it("status lists a missing day-3 read and an unrecorded upload; none once both reads exist", () => {
    const ch = channel();
    const early = analyticsStatus(ch, new Date("2026-12-17T12:00:00Z"));
    expect(early.gaps).toEqual([]); // day 3 not due yet; pi-blocks not planned yet

    const late = analyticsStatus(ch, new Date("2026-12-21T12:00:00Z"));
    expect(late.gaps).toHaveLength(2);
    expect(late.gaps[0]).toMatch(/a_gate-drop.*day-3 read missing/);
    expect(late.gaps[1]).toMatch(/b_pi-blocks.*no YouTube video id recorded/);

    appendRead(ch, parsePaste(fill(ch, 3, { read_at: "2026-12-18 23:30", views: "100" }), ch, NOW));
    appendRead(ch, parsePaste(fill(ch, 7, { read_at: "2026-12-22 23:30", views: "300" }), ch, NOW));
    const after = analyticsStatus(ch, new Date("2026-12-23T12:00:00Z"));
    expect(after.gaps.filter((g) => g.includes("a_gate-drop"))).toEqual([]);
    expect(after.uploads[0]!.reads).toMatchObject({ day3: { state: "done" }, day7: { state: "done" } });
  });
});
