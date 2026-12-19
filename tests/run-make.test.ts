import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { usageFile } from "../src/agent/call.js";
import { exitCodeFor } from "../src/core/errors.js";
import { runsDir } from "../src/run/orchestrator.js";
import { MAKE_STAGES, makeRun, tableFor } from "../src/run/make.js";
import { packPost } from "../src/run/stages.js";
import { RUN_STAGES } from "../src/run/stages.js";

/** AGE-6 T-007: `mf run make` input checks (FR-001), cover times (FR-008), stage table per run. */

const FAKE = path.resolve(import.meta.dirname, "fixtures", "agent", "fake-claude.mjs");

let studio: string;
let channel: string;

beforeEach(() => {
  studio = fs.mkdtempSync(path.join(os.tmpdir(), "mf-make-"));
  process.env.MF_STUDIO = studio;
  process.env.MF_CLAUDE_BIN = FAKE;
  process.env.FAKE_CLAUDE_COUNTER = path.join(studio, "count");
  channel = path.join(studio, "channel");
  fs.mkdirSync(channel);
  fs.writeFileSync(path.join(channel, "channel.json"), JSON.stringify({ id: "test", concept_register: "concepts.jsonl" }));
  fs.writeFileSync(path.join(channel, "concepts.jsonl"), "");
});

afterEach(() => {
  for (const k of ["MF_STUDIO", "MF_CLAUDE_BIN", "FAKE_CLAUDE_COUNTER"]) delete process.env[k];
  fs.rmSync(studio, { recursive: true, force: true });
});

const noCallNoRun = () => {
  expect(fs.existsSync(process.env.FAKE_CLAUDE_COUNTER!)).toBe(false);
  expect(fs.existsSync(usageFile())).toBe(false);
  expect(fs.existsSync(runsDir()) ? fs.readdirSync(runsDir()) : []).toEqual([]);
};

describe("mf run make input checks (FR-001)", () => {
  it("unknown scene type: E_SCENE_UNKNOWN (exit 2), no call, no run folder", async () => {
    const e = await makeRun("no-such-scene", "an idea", { channel }).catch((x) => x);
    expect(e.code).toBe("E_SCENE_UNKNOWN");
    expect(exitCodeFor(e.code)).toBe(2);
    noCallNoRun();
  });

  it("empty idea: E_USAGE, no call, no run folder", async () => {
    for (const idea of ["", "   "]) {
      const e = await makeRun("gate-drop", idea, { channel }).catch((x) => x);
      expect(e.code).toBe("E_USAGE");
    }
    noCallNoRun();
  });

  it("bad slot or missing channel: exit-2 error, no call, no run folder", async () => {
    expect((await makeRun("gate-drop", "idea", { channel, slot: "22 Dec noon" }).catch((x) => x)).code).toBe("E_USAGE");
    expect((await makeRun("gate-drop", "idea", { channel: path.join(studio, "nope") }).catch((x) => x)).code).toBe("E_FILE_NOT_FOUND");
    noCallNoRun();
  });

  it("an existing run id: E_RUN_EXISTS", async () => {
    fs.mkdirSync(path.join(runsDir(), "taken"), { recursive: true });
    const e = await makeRun("gate-drop", "idea", { channel, id: "taken" }).catch((x) => x);
    expect(e.code).toBe("E_RUN_EXISTS");
    expect(fs.existsSync(process.env.FAKE_CLAUDE_COUNTER!)).toBe(false);
  });
});

describe("stage tables", () => {
  it("make runs resume with the make table, start runs with the AGE-4 table", () => {
    const mk = (id: string, options: object) => {
      fs.mkdirSync(path.join(runsDir(), id), { recursive: true });
      fs.writeFileSync(path.join(runsDir(), id, "options.json"), JSON.stringify(options));
    };
    mk("m", { make: { type: "gate-drop", idea: "x", channel } });
    mk("s", { raw_only: true });
    expect(tableFor("m")).toBe(MAKE_STAGES);
    expect(tableFor("s")).toBe(RUN_STAGES);
    expect(MAKE_STAGES.map((s) => s.name)).toEqual(["brief", "novelty", "seed_search", "render", "qa", "release_text", "pack"]);
  });
});

describe("pack copy of post.json (FR-008)", () => {
  it("adds cover times at the middle of the video only when post.json has none", () => {
    const post = { title: "t", platforms: { tiktok: { caption: "c" }, instagram: { caption: "c" } } };
    const out = packPost(post, 25.65) as { platforms: Record<string, Record<string, unknown>> };
    expect(out.platforms.tiktok!.cover_timestamp_ms).toBe(12825);
    expect(out.platforms.instagram!.thumb_offset_ms).toBe(12825);
    expect(post.platforms.tiktok).toEqual({ caption: "c" }); // the user's object is not changed

    const own = { title: "t", platforms: { tiktok: { caption: "c", cover_timestamp_ms: 3000 }, instagram: { caption: "c", thumb_offset_ms: 4000 } } };
    const kept = packPost(own, 25.65) as typeof own;
    expect(kept.platforms.tiktok.cover_timestamp_ms).toBe(3000);
    expect(kept.platforms.instagram.thumb_offset_ms).toBe(4000);
  });
});
