/**
 * T-07 bake-off (ASM-8, decision 36): one sound path for both clips.
 * Reads audio events (motionforge-js telemetry or bouncekit b-events.json, both have `audioEvents`),
 * mixes them with the live mixer and the escape-rings scene audio settings, then the first-pass WAV master.
 * The final two-pass loudness (-14 LUFS / -1 dBTP) runs on the muxed MP4: see `--master-mp4`.
 *
 *   npx tsx scripts/bakeoff-audio.ts mix <events.json> <durationSec> <out.wav>
 *   npx tsx scripts/bakeoff-audio.ts master-mp4 <file.mp4>
 */
import fs from "node:fs";
import { mixEventsOffline, type MixStats } from "../src/audio/offline-mixer.js";
import { masterFinalMp4, masterWavLoudness } from "../src/audio/mastering.js";
import { RenderConfigSchema } from "../src/core/config.js";
import { createScene } from "../src/scenes/index.js";
import type { ScheduledAudioEvent } from "../src/core/telemetry.js";

async function main(): Promise<void> {
  const [cmd, ...args] = process.argv.slice(2);
  // Same sound for both paths: the escape-rings scene audio (instrument, MIDI track, foley kit).
  const config = RenderConfigSchema.parse({ audio: createScene("escape-rings", { rings: 10 }).defaultAudio ?? {} });
  if (cmd === "mix") {
    const [eventsFile, dur, outWav] = args;
    if (!eventsFile || !dur || !outWav) throw new Error("usage: mix <events.json> <durationSec> <out.wav>");
    const events = (JSON.parse(fs.readFileSync(eventsFile, "utf-8")) as { audioEvents: ScheduledAudioEvent[] }).audioEvents;
    const rawWav = outWav.replace(/\.wav$/i, ".raw.wav");
    const stats: MixStats = { hits: 0, maxIdenticalRun: 0 };
    await mixEventsOffline(events, Number(dur), config.audio, rawWav, stats);
    masterWavLoudness(rawWav, outWav, config.audio.targetLufs);
    fs.unlinkSync(rawWav);
    console.log(JSON.stringify({ events: events.length, ...stats, wav: outWav }));
  } else if (cmd === "master-mp4") {
    const [mp4] = args;
    if (!mp4) throw new Error("usage: master-mp4 <file.mp4>");
    console.log(JSON.stringify(masterFinalMp4(mp4, config.audio.targetLufs, -1)));
  } else {
    throw new Error("commands: mix | master-mp4");
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
