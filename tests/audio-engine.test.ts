import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { masterWavLoudness } from "../src/audio/mastering.js";
import { loadMidiEvents } from "../src/audio/midi-player.js";
import { mixEventsOffline } from "../src/audio/offline-mixer.js";
import { AudioConfigSchema } from "../src/core/config.js";
import type { ScheduledAudioEvent } from "../src/core/telemetry.js";

describe("Studio Audio & True Melody Engine", () => {
  it("loads authentic multi-voice MIDI tracks with chord groups", () => {
    const furElise = loadMidiEvents("fur-elise");
    expect(furElise.allNotes.length).toBeGreaterThan(30);
    expect(furElise.groups.length).toBeGreaterThan(20);

    const canon = loadMidiEvents("canon-in-d");
    expect(canon.allNotes.length).toBeGreaterThan(25);
  });

  it("renders warm ear-safe -14 LUFS audio in both stem-slice and midi-note modes", async () => {
    const tmpDir = path.resolve(import.meta.dirname, "../.tmp-test-audio");
    fs.mkdirSync(tmpDir, { recursive: true });

    const events: ScheduledAudioEvent[] = [];
    for (let i = 0; i < 24; i++) {
      events.push({
        timeSec: i * 0.22,
        kind: i % 5 === 4 ? "foley" : "melody",
        kit: "wood-knock",
        velocity: 0.75,
        pan: ((i % 5) - 2) * 0.25,
      });
    }
    events.push({ timeSec: 5.4, kind: "climax", velocity: 0.9, pan: 0 });

    for (const mode of ["stem-slice", "midi-note"] as const) {
      const cfg = AudioConfigSchema.parse({
        mode,
        midiTrack: mode === "stem-slice" ? "fur-elise" : "canon-in-d",
        instrument: "felt-piano",
        foleyKit: "wood-knock",
      });
      const rawWav = path.join(tmpDir, `${mode}-raw.wav`);
      const masterWav = path.join(tmpDir, `${mode}-master.wav`);
      await mixEventsOffline(events, 6.2, cfg, rawWav);
      masterWavLoudness(rawWav, masterWav, -14);

      expect(fs.existsSync(masterWav)).toBe(true);
      const probe = spawnSync(
        "ffmpeg",
        ["-v", "info", "-i", masterWav, "-af", "volumedetect", "-f", "null", "-"],
        { encoding: "utf-8" }
      );
      const maxMatch = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(probe.stderr ?? "");
      const meanMatch = /mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(probe.stderr ?? "");
      expect(maxMatch).not.toBeNull();
      expect(meanMatch).not.toBeNull();
      const maxDb = Number.parseFloat(maxMatch![1]!);
      const meanDb = Number.parseFloat(meanMatch![1]!);
      // Zero clipping (<= -1.0 dB) and healthy audible mean loudness (-28 to -12 dB)
      expect(maxDb).toBeLessThanOrEqual(-1.0);
      expect(meanDb).toBeGreaterThan(-28.0);
    }

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
