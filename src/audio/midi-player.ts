import fs from "node:fs";
import path from "node:path";
import * as midiPkg from "@tonejs/midi";
const Midi = (midiPkg as unknown as { Midi?: typeof import("@tonejs/midi").Midi; default?: { Midi: typeof import("@tonejs/midi").Midi } }).Midi ?? (midiPkg as unknown as { default: { Midi: typeof import("@tonejs/midi").Midi } }).default.Midi;
import { OfflineAudioContext } from "node-web-audio-api";

import { readWavFile, type DecodedWav } from "./foley-bank.js";

const ASSETS = path.resolve(import.meta.dirname, "../../assets");
const SAMPLE_MIDIS = [36, 39, 42, 45, 48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84];

export interface MidiNoteEvent {
  midi: number;
  timeSec: number;
  durationSec: number;
  velocity: number;
}

export class InstrumentSampler {
  private readonly samples = new Map<number, DecodedWav>();

  constructor(readonly instrument: "felt-piano" | "wooden-marimba" | "kalimba") {
    const dir = path.join(ASSETS, "instruments", instrument);
    for (const m of SAMPLE_MIDIS) {
      const p = path.join(dir, `note-${m}.wav`);
      if (fs.existsSync(p)) {
        this.samples.set(m, readWavFile(p));
      }
    }
    if (this.samples.size === 0) {
      throw new Error(`Instrument '${instrument}' samples missing in ${dir}. Run npm run setup-audio.`);
    }
  }

  resolveSample(targetMidi: number): { wav: DecodedWav; playbackRate: number } {
    let bestMidi = SAMPLE_MIDIS[0]!;
    let bestDiff = Infinity;
    for (const m of SAMPLE_MIDIS) {
      if (!this.samples.has(m)) continue;
      const diff = Math.abs(targetMidi - m);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestMidi = m;
      }
    }
    const semitones = targetMidi - bestMidi;
    return {
      wav: this.samples.get(bestMidi)!,
      playbackRate: Math.pow(2, semitones / 12),
    };
  }
}

export function loadMidiEvents(trackName: string): {
  durationSec: number;
  groups: MidiNoteEvent[][];
  allNotes: MidiNoteEvent[];
} {
  const fileName = trackName.endsWith(".mid") ? trackName : `${trackName}.mid`;
  const midiPath = path.join(ASSETS, "midi", fileName);
  if (!fs.existsSync(midiPath)) {
    throw new Error(`MIDI file not found: ${midiPath}. Run npm run setup-audio.`);
  }
  const midi = new Midi(fs.readFileSync(midiPath));
  const allNotes: MidiNoteEvent[] = [];
  for (const track of midi.tracks) {
    for (const n of track.notes) {
      allNotes.push({
        midi: n.midi,
        timeSec: n.time,
        durationSec: Math.max(0.12, n.duration),
        velocity: n.velocity,
      });
    }
  }
  allNotes.sort((a, b) => a.timeSec - b.timeSec || b.midi - a.midi);

  // Group simultaneous chords (notes starting within 25ms) so Note-by-Note mode preserves harmony!
  const groups: MidiNoteEvent[][] = [];
  for (const n of allNotes) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(n.timeSec - last[0]!.timeSec) <= 0.025) {
      last.push(n);
    } else {
      groups.push([n]);
    }
  }

  return {
    durationSec: Math.max(2.0, midi.duration),
    groups,
    allNotes,
  };
}

/**
 * Pre-renders a complete MIDI song cleanly into a stereo Float32AudioBuffer using node-web-audio-api
 * OfflineAudioContext so Progressive Stem-Slice mode delivers 100% accurate harmony & rhythm.
 */
export async function renderMidiStemBuffer(
  trackName: string,
  instrument: "felt-piano" | "wooden-marimba" | "kalimba",
  sampleRate = 48000
): Promise<{ left: Float32Array; right: Float32Array; durationSec: number }> {
  const { durationSec, allNotes } = loadMidiEvents(trackName);
  const sampler = new InstrumentSampler(instrument);
  const totalDur = durationSec + 2.0;
  const oac = new OfflineAudioContext(2, Math.ceil(totalDur * sampleRate), sampleRate);

  for (const n of allNotes) {
    const { wav, playbackRate } = sampler.resolveSample(n.midi);
    const ab = oac.createBuffer(2, wav.left.length, wav.sampleRate);
    ab.getChannelData(0).set(wav.left);
    ab.getChannelData(1).set(wav.right);

    const src = oac.createBufferSource();
    src.buffer = ab;
    src.playbackRate.value = playbackRate;

    const gain = oac.createGain();
    const g = 0.28 + n.velocity * 0.45;
    gain.gain.setValueAtTime(g, n.timeSec);
    const stopAt = n.timeSec + Math.min(wav.left.length / wav.sampleRate, n.durationSec + 0.65);
    gain.gain.exponentialRampToValueAtTime(0.001, stopAt);

    src.connect(gain);
    gain.connect(oac.destination);
    src.start(n.timeSec);
    src.stop(stopAt + 0.02);
  }

  const rendered = await oac.startRendering();
  return {
    left: new Float32Array(rendered.getChannelData(0)),
    right: new Float32Array(rendered.getChannelData(1)),
    durationSec,
  };
}
