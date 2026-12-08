import fs from "node:fs";
import path from "node:path";
import * as midiPkg from "@tonejs/midi";
const Midi = (midiPkg as unknown as { Midi?: typeof import("@tonejs/midi").Midi; default?: { Midi: typeof import("@tonejs/midi").Midi } }).Midi ?? (midiPkg as unknown as { default: { Midi: typeof import("@tonejs/midi").Midi } }).default.Midi;

const ROOT = path.resolve(import.meta.dirname, "..");
const ASSETS = path.join(ROOT, "assets");
const SR = 48000;

function writeWav16Stereo(filePath: string, left: Float32Array, right?: Float32Array): void {
  const r = right ?? left;
  const n = left.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 4, 40);

  let off = 44;
  for (let i = 0; i < n; i++) {
    const sl = Math.max(-0.98, Math.min(0.98, left[i]!));
    const sr = Math.max(-0.98, Math.min(0.98, r[i]!));
    buf.writeInt16LE(Math.round(sl * 32767), off);
    buf.writeInt16LE(Math.round(sr * 32767), off + 2);
    off += 4;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buf);
}

/** One-pole low-pass filter to guarantee zero harsh >5.5kHz digital glare. */
function lowpassInPlace(samples: Float32Array, cutoffHz: number): void {
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const dt = 1 / SR;
  const alpha = dt / (rc + dt);
  let y = 0;
  for (let i = 0; i < samples.length; i++) {
    y += alpha * (samples[i]! - y);
    samples[i] = y;
  }
}

function normalizePeak(samples: Float32Array, targetPeak = 0.65): void {
  let maxAbs = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]!);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs > 1e-6) {
    const g = targetPeak / maxAbs;
    for (let i = 0; i < samples.length; i++) {
      samples[i] = samples[i]! * g;
    }
  }
  // Smooth fade-in (2ms) and fade-out (10ms) to guarantee zero clicks
  const fi = Math.min(samples.length, Math.round(SR * 0.002));
  const fo = Math.min(samples.length, Math.round(SR * 0.01));
  for (let i = 0; i < fi; i++) samples[i] *= i / fi;
  for (let i = 0; i < fo; i++) samples[samples.length - 1 - i] *= i / fo;
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function synthFeltPianoNote(freq: number, durSec = 1.6): Float32Array {
  const n = Math.round(SR * durSec);
  const out = new Float32Array(n);
  // Warm felt hammer thump + gently damped harmonic partials
  const partials = [
    { mult: 1.0, amp: 1.0, decay: 2.4 },
    { mult: 2.001, amp: 0.42, decay: 3.6 },
    { mult: 3.004, amp: 0.16, decay: 5.5 },
    { mult: 4.009, amp: 0.06, decay: 8.5 },
  ];
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const attack = 1 - Math.exp(-t / 0.005);
    let sum = 0;
    for (const p of partials) {
      if (freq * p.mult < 5200) {
        sum += p.amp * Math.exp(-t * p.decay) * Math.sin(2 * Math.PI * freq * p.mult * t);
      }
    }
    // Soft felt hammer body impulse
    const hammer = 0.15 * Math.exp(-t * 90) * Math.sin(2 * Math.PI * Math.min(260, freq * 0.5) * t);
    out[i] = attack * (sum + hammer);
  }
  lowpassInPlace(out, 4200);
  normalizePeak(out, 0.72);
  return out;
}

function synthWoodenMarimbaNote(freq: number, durSec = 0.75): Float32Array {
  const n = Math.round(SR * durSec);
  const out = new Float32Array(n);
  // Hollow rosewood bar: fundamental + muted 4th harmonic (3.98x) + mallet thump
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const att = 1 - Math.exp(-t / 0.003);
    const f1 = Math.exp(-t * 6.5) * Math.sin(2 * Math.PI * freq * t);
    const f2 =
      freq * 3.98 < 5500
        ? 0.22 * Math.exp(-t * 22.0) * Math.sin(2 * Math.PI * freq * 3.98 * t)
        : 0;
    const mallet = 0.18 * Math.exp(-t * 140) * Math.sin(2 * Math.PI * 190 * t);
    out[i] = att * (f1 + f2 + mallet);
  }
  lowpassInPlace(out, 4800);
  normalizePeak(out, 0.72);
  return out;
}

function synthKalimbaNote(freq: number, durSec = 0.95): Float32Array {
  const n = Math.round(SR * durSec);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const att = 1 - Math.exp(-t / 0.0025);
    const f1 = Math.exp(-t * 4.5) * Math.sin(2 * Math.PI * freq * t);
    const f2 = 0.18 * Math.exp(-t * 12) * Math.sin(2 * Math.PI * freq * 2.85 * t);
    out[i] = att * (f1 + f2);
  }
  lowpassInPlace(out, 4400);
  normalizePeak(out, 0.68);
  return out;
}

function buildFoleyAssets(): void {
  const sfxDir = path.join(ASSETS, "sfx");

  // 1. wood-knock-0..4 (warm rosewood tap)
  for (let v = 0; v < 5; v++) {
    const n = Math.round(SR * 0.14);
    const out = new Float32Array(n);
    const base = 285 + v * 19;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const att = 1 - Math.exp(-t / 0.0015);
      const body =
        Math.exp(-t * 42) * Math.sin(2 * Math.PI * base * t) +
        0.48 * Math.exp(-t * 68) * Math.sin(2 * Math.PI * (base * 1.62) * t) +
        0.2 * Math.exp(-t * 110) * Math.sin(2 * Math.PI * (base * 2.75) * t);
      out[i] = att * body;
    }
    lowpassInPlace(out, 3200);
    normalizePeak(out, 0.58);
    writeWav16Stereo(path.join(sfxDir, `wood-knock-${v}.wav`), out);
  }

  // 2. glass-marble-0..4 (warm damped ceramic/glass click — NO piercing 4kHz spikes)
  for (let v = 0; v < 5; v++) {
    const n = Math.round(SR * 0.16);
    const out = new Float32Array(n);
    const f1 = 760 + v * 48;
    const f2 = f1 * 1.48;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const att = 1 - Math.exp(-t / 0.0012);
      out[i] =
        att *
        (Math.exp(-t * 38) * Math.sin(2 * Math.PI * f1 * t) +
          0.42 * Math.exp(-t * 58) * Math.sin(2 * Math.PI * f2 * t));
    }
    lowpassInPlace(out, 3600);
    normalizePeak(out, 0.52);
    writeWav16Stereo(path.join(sfxDir, `glass-marble-${v}.wav`), out);
  }

  // 3. felt-pop-0..4 (smooth bubble/felt bounce pop)
  for (let v = 0; v < 5; v++) {
    const n = Math.round(SR * 0.11);
    const out = new Float32Array(n);
    const startF = 185 + v * 14;
    const endF = startF * 1.75;
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const u = t / 0.11;
      const freq = startF + (endF - startF) * Math.min(1, u * 2.2);
      phase += (2 * Math.PI * freq) / SR;
      const env = (1 - Math.exp(-t / 0.003)) * Math.exp(-t * 48);
      out[i] = env * Math.sin(phase);
    }
    lowpassInPlace(out, 2800);
    normalizePeak(out, 0.56);
    writeWav16Stereo(path.join(sfxDir, `felt-pop-${v}.wav`), out);
  }

  // 4. soft-thud-0..4 (deep warm hydraulic press impact)
  for (let v = 0; v < 5; v++) {
    const n = Math.round(SR * 0.22);
    const out = new Float32Array(n);
    const startF = 125 + v * 8;
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const freq = 52 + (startF - 52) * Math.exp(-t * 28);
      phase += (2 * Math.PI * freq) / SR;
      const env = (1 - Math.exp(-t / 0.004)) * Math.exp(-t * 18);
      out[i] = env * Math.sin(phase);
    }
    lowpassInPlace(out, 1200);
    normalizePeak(out, 0.68);
    writeWav16Stereo(path.join(sfxDir, `soft-thud-${v}.wav`), out);
  }

  // 5. whoosh-transition.wav (0.36s silky warm air sweep)
  {
    const dur = 0.36;
    const n = Math.round(SR * dur);
    const out = new Float32Array(n);
    let seed = 1337;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296 - 0.5;
    };
    let lp = 0;
    let lp2 = 0;
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const env = Math.sin(Math.PI * u) ** 1.6;
      const cutoff = 280 + 950 * Math.sin(Math.PI * u);
      const rc = 1 / (2 * Math.PI * cutoff);
      const a = (1 / SR) / (rc + 1 / SR);
      lp += a * (rand() - lp);
      lp2 += a * (lp - lp2);
      out[i] = env * lp2 * 3.5;
    }
    lowpassInPlace(out, 2400);
    normalizePeak(out, 0.32);
    writeWav16Stereo(path.join(sfxDir, "whoosh-transition.wav"), out);
  }

  // 6. chime-complete.wav (warm Dmaj9 completion bloom)
  {
    const dur = 1.4;
    const n = Math.round(SR * dur);
    const out = new Float32Array(n);
    const freqs = [293.66, 440.0, 554.37, 659.25];
    for (const f of freqs) {
      const note = synthFeltPianoNote(f, dur);
      for (let i = 0; i < n; i++) out[i] += note[i]! * 0.35;
    }
    normalizePeak(out, 0.62);
    writeWav16Stereo(path.join(sfxDir, "chime-complete.wav"), out);
  }
}

function buildInstrumentBanks(): void {
  // Multi-sample every 3 semitones from MIDI 36 (C2) to 84 (C6)
  const banks: Array<{ name: string; fn: (f: number) => Float32Array }> = [
    { name: "felt-piano", fn: (f) => synthFeltPianoNote(f, 1.8) },
    { name: "wooden-marimba", fn: (f) => synthWoodenMarimbaNote(f, 0.8) },
    { name: "kalimba", fn: (f) => synthKalimbaNote(f, 1.0) },
  ];
  for (const bank of banks) {
    const dir = path.join(ASSETS, "instruments", bank.name);
    for (let midi = 36; midi <= 84; midi += 3) {
      const wav = bank.fn(midiToFreq(midi));
      writeWav16Stereo(path.join(dir, `note-${midi}.wav`), wav);
    }
  }
}

type NoteTuple = [string, number, number]; // [pitch, beatsDur, velocity]

function buildAuthenticMidis(): void {
  const midiDir = path.join(ASSETS, "midi");
  fs.mkdirSync(midiDir, { recursive: true });

  const writeSong = (
    fileName: string,
    bpm: number,
    leadNotes: NoteTuple[],
    bassNotes: Array<{ timeBeats: number; pitch: string; durBeats: number; vel: number }>
  ): void => {
    const midi = new Midi();
    midi.header.setTempo(bpm);
    const lead = midi.addTrack();
    let cursor = 0;
    for (const [pitch, dur, vel] of leadNotes) {
      if (pitch !== "REST") {
        lead.addNote({
          name: pitch,
          time: (cursor * 60) / bpm,
          duration: (dur * 60) / bpm,
          velocity: vel,
        });
      }
      cursor += dur;
    }
    const bass = midi.addTrack();
    for (const b of bassNotes) {
      bass.addNote({
        name: b.pitch,
        time: (b.timeBeats * 60) / bpm,
        duration: (b.durBeats * 60) / bpm,
        velocity: b.vel,
      });
    }
    fs.writeFileSync(path.join(midiDir, fileName), Buffer.from(midi.toArray()));
  };

  // 1. Fur Elise (Beethoven, WoO 59) — authentic melody + arpeggiated LH bass
  const furEliseLead: NoteTuple[] = [
    ["E5", 0.5, 0.8], ["D#5", 0.5, 0.78], ["E5", 0.5, 0.82], ["D#5", 0.5, 0.78], ["E5", 0.5, 0.82],
    ["B4", 0.5, 0.75], ["D5", 0.5, 0.8], ["C5", 0.5, 0.76], ["A4", 1.0, 0.82],
    ["C4", 0.5, 0.68], ["E4", 0.5, 0.72], ["A4", 0.5, 0.78], ["B4", 1.0, 0.82],
    ["E4", 0.5, 0.7], ["G#4", 0.5, 0.75], ["B4", 0.5, 0.78], ["C5", 1.0, 0.84],
    ["E4", 0.5, 0.72],
    ["E5", 0.5, 0.82], ["D#5", 0.5, 0.78], ["E5", 0.5, 0.82], ["D#5", 0.5, 0.78], ["E5", 0.5, 0.82],
    ["B4", 0.5, 0.76], ["D5", 0.5, 0.8], ["C5", 0.5, 0.76], ["A4", 1.0, 0.82],
    ["C4", 0.5, 0.68], ["E4", 0.5, 0.72], ["A4", 0.5, 0.78], ["B4", 1.0, 0.82],
    ["E4", 0.5, 0.72], ["C5", 0.5, 0.78], ["B4", 0.5, 0.76], ["A4", 1.0, 0.82],
    // B section
    ["B4", 0.5, 0.76], ["C5", 0.5, 0.8], ["D5", 0.5, 0.84], ["E5", 1.5, 0.88],
    ["G4", 0.5, 0.72], ["F5", 0.5, 0.84], ["E5", 0.5, 0.8], ["D5", 1.5, 0.82],
    ["F4", 0.5, 0.72], ["E5", 0.5, 0.82], ["D5", 0.5, 0.78], ["C5", 1.5, 0.82],
    ["E4", 0.5, 0.7], ["D5", 0.5, 0.78], ["C5", 0.5, 0.76], ["B4", 1.5, 0.82],
  ];
  const furEliseBass = [
    { timeBeats: 4.0, pitch: "A2", durBeats: 1.5, vel: 0.55 },
    { timeBeats: 4.5, pitch: "E3", durBeats: 1.0, vel: 0.48 },
    { timeBeats: 5.0, pitch: "A3", durBeats: 1.0, vel: 0.48 },
    { timeBeats: 7.0, pitch: "E2", durBeats: 1.5, vel: 0.55 },
    { timeBeats: 7.5, pitch: "E3", durBeats: 1.0, vel: 0.48 },
    { timeBeats: 8.0, pitch: "G#3", durBeats: 1.0, vel: 0.48 },
    { timeBeats: 10.0, pitch: "A2", durBeats: 1.5, vel: 0.55 },
    { timeBeats: 14.5, pitch: "A2", durBeats: 1.5, vel: 0.55 },
    { timeBeats: 17.5, pitch: "E2", durBeats: 1.5, vel: 0.55 },
    { timeBeats: 20.5, pitch: "A2", durBeats: 1.5, vel: 0.55 },
    { timeBeats: 23.0, pitch: "C3", durBeats: 1.5, vel: 0.52 },
    { timeBeats: 26.0, pitch: "G2", durBeats: 1.5, vel: 0.52 },
    { timeBeats: 29.0, pitch: "A2", durBeats: 1.5, vel: 0.52 },
    { timeBeats: 32.0, pitch: "E2", durBeats: 1.5, vel: 0.55 },
  ];
  writeSong("fur-elise.mid", 116, furEliseLead, furEliseBass);

  // 2. Canon in D (Pachelbel) — authentic descending progression + rising variation
  const canonLead: NoteTuple[] = [
    ["F#5", 1, 0.82], ["E5", 1, 0.78], ["D5", 1, 0.8], ["C#5", 1, 0.76],
    ["B4", 1, 0.76], ["A4", 1, 0.74], ["B4", 1, 0.76], ["C#5", 1, 0.78],
    ["D5", 0.5, 0.8], ["F#5", 0.5, 0.82], ["A5", 0.5, 0.85], ["G5", 0.5, 0.82],
    ["F#5", 0.5, 0.8], ["D5", 0.5, 0.78], ["F#5", 0.5, 0.82], ["E5", 0.5, 0.78],
    ["D5", 0.5, 0.78], ["B4", 0.5, 0.75], ["D5", 0.5, 0.78], ["A5", 0.5, 0.85],
    ["G5", 0.5, 0.82], ["B5", 0.5, 0.88], ["A5", 0.5, 0.84], ["G5", 0.5, 0.8],
    ["F#5", 0.5, 0.82], ["D5", 0.5, 0.78], ["E5", 0.5, 0.78], ["C#5", 0.5, 0.76],
    ["D5", 0.5, 0.8], ["F#5", 0.5, 0.82], ["A5", 0.5, 0.85], ["A4", 0.5, 0.74],
  ];
  const canonChords = ["D3", "A2", "B2", "F#2", "G2", "D2", "G2", "A2"];
  const canonBass = canonChords.flatMap((p, idx) => [
    { timeBeats: idx * 2, pitch: p, durBeats: 1.9, vel: 0.58 },
  ]);
  writeSong("canon-in-d.mid", 84, canonLead, canonBass);

  // 3. Moonlight Sonata Mvt. 1 (Beethoven) — exact C# minor triplet ostinato
  const moonlightPatterns: Array<[string, string[]]> = [
    ["C#3", ["G#3", "C#4", "E4"]],
    ["C#3", ["G#3", "C#4", "E4"]],
    ["B2", ["G#3", "C#4", "E4"]],
    ["B2", ["G#3", "C#4", "E4"]],
    ["A2", ["A3", "C#4", "E4"]],
    ["F#2", ["A3", "D4", "F#4"]],
    ["G#2", ["G#3", "C4", "F#4"]],
    ["G#2", ["G#3", "C#4", "E4"]],
  ];
  const moonLead: NoteTuple[] = [];
  const moonBass: Array<{ timeBeats: number; pitch: string; durBeats: number; vel: number }> = [];
  let mBeat = 0;
  for (const [bPitch, tri] of moonlightPatterns) {
    moonBass.push({ timeBeats: mBeat, pitch: bPitch, durBeats: 1.95, vel: 0.55 });
    for (let rep = 0; rep < 2; rep++) {
      for (const n of tri) {
        moonLead.push([n, 1 / 3, 0.7]);
        mBeat += 1 / 3;
      }
    }
  }
  writeSong("moonlight-sonata.mid", 62, moonLead, moonBass);

  // 4. Ode to Joy (Beethoven)
  const odeLead: NoteTuple[] = [
    ["F#4", 1, 0.8], ["F#4", 1, 0.8], ["G4", 1, 0.82], ["A4", 1, 0.85],
    ["A4", 1, 0.84], ["G4", 1, 0.8], ["F#4", 1, 0.78], ["E4", 1, 0.76],
    ["D4", 1, 0.76], ["D4", 1, 0.76], ["E4", 1, 0.78], ["F#4", 1, 0.82],
    ["F#4", 1.5, 0.84], ["E4", 0.5, 0.76], ["E4", 2, 0.76],
    ["F#4", 1, 0.8], ["F#4", 1, 0.8], ["G4", 1, 0.82], ["A4", 1, 0.85],
    ["A4", 1, 0.84], ["G4", 1, 0.8], ["F#4", 1, 0.78], ["E4", 1, 0.76],
    ["D4", 1, 0.76], ["D4", 1, 0.76], ["E4", 1, 0.78], ["F#4", 1, 0.82],
    ["E4", 1.5, 0.8], ["D4", 0.5, 0.76], ["D4", 2, 0.8],
  ];
  const odeBass = [
    { timeBeats: 0, pitch: "D3", durBeats: 3.8, vel: 0.56 },
    { timeBeats: 4, pitch: "A2", durBeats: 3.8, vel: 0.56 },
    { timeBeats: 8, pitch: "D3", durBeats: 3.8, vel: 0.56 },
    { timeBeats: 12, pitch: "A2", durBeats: 3.8, vel: 0.56 },
    { timeBeats: 16, pitch: "D3", durBeats: 3.8, vel: 0.56 },
    { timeBeats: 20, pitch: "A2", durBeats: 3.8, vel: 0.56 },
    { timeBeats: 24, pitch: "D3", durBeats: 3.8, vel: 0.56 },
    { timeBeats: 28, pitch: "D3", durBeats: 3.8, vel: 0.58 },
  ];
  writeSong("ode-to-joy.mid", 118, odeLead, odeBass);

  // 5. In the Hall of the Mountain King (Grieg)
  const mkLead: NoteTuple[] = [
    ["B3", 0.5, 0.72], ["C#4", 0.5, 0.74], ["D4", 0.5, 0.76], ["E4", 0.5, 0.78],
    ["F#4", 0.5, 0.82], ["D4", 0.5, 0.76], ["F#4", 1.0, 0.84],
    ["F4", 0.5, 0.8], ["C#4", 0.5, 0.76], ["F4", 1.0, 0.82],
    ["E4", 0.5, 0.78], ["C4", 0.5, 0.74], ["E4", 1.0, 0.8],
    ["B3", 0.5, 0.74], ["C#4", 0.5, 0.76], ["D4", 0.5, 0.78], ["E4", 0.5, 0.8],
    ["F#4", 0.5, 0.84], ["D4", 0.5, 0.78], ["F#4", 0.5, 0.84], ["B4", 0.5, 0.88],
    ["A4", 0.5, 0.86], ["F#4", 0.5, 0.82], ["D4", 0.5, 0.78], ["F#4", 0.5, 0.82], ["A4", 2.0, 0.88],
  ];
  const mkBass = [
    { timeBeats: 0, pitch: "B2", durBeats: 1.5, vel: 0.58 },
    { timeBeats: 2, pitch: "F#2", durBeats: 1.5, vel: 0.54 },
    { timeBeats: 4, pitch: "B2", durBeats: 1.5, vel: 0.58 },
    { timeBeats: 6, pitch: "E2", durBeats: 1.5, vel: 0.54 },
    { timeBeats: 8, pitch: "B2", durBeats: 1.5, vel: 0.58 },
    { timeBeats: 10, pitch: "F#2", durBeats: 1.5, vel: 0.58 },
    { timeBeats: 12, pitch: "B2", durBeats: 2.0, vel: 0.62 },
  ];
  writeSong("mountain-king.mid", 128, mkLead, mkBass);

  // 6. Gymnopedie No. 1 (Satie) — soothing slow ASMR piano
  const gymLead: NoteTuple[] = [
    ["REST", 1, 0], ["F#5", 1, 0.74], ["A5", 1, 0.78],
    ["G5", 1, 0.76], ["F#5", 1, 0.74], ["C#5", 1, 0.72],
    ["B4", 1, 0.7], ["C#5", 1, 0.72], ["D5", 1, 0.74],
    ["A4", 3, 0.72],
    ["F#4", 3, 0.68],
  ];
  const gymBass = [
    { timeBeats: 0, pitch: "G2", durBeats: 2.8, vel: 0.52 },
    { timeBeats: 3, pitch: "D3", durBeats: 2.8, vel: 0.52 },
    { timeBeats: 6, pitch: "G2", durBeats: 2.8, vel: 0.52 },
    { timeBeats: 9, pitch: "D3", durBeats: 2.8, vel: 0.52 },
    { timeBeats: 12, pitch: "G2", durBeats: 2.8, vel: 0.52 },
  ];
  writeSong("gymnopedie-1.mid", 74, gymLead, gymBass);
}

console.log("[setup-audio] Generating studio warm acoustic foley kits...");
buildFoleyAssets();
console.log("[setup-audio] Generating multi-sampled warm instrument banks...");
buildInstrumentBanks();
console.log("[setup-audio] Generating authentic public-domain MIDI tracks...");
buildAuthenticMidis();
console.log("[setup-audio] Done! Assets ready under", ASSETS);
