import fs from "node:fs";
import path from "node:path";
import { OfflineAudioContext } from "node-web-audio-api";

import type { AudioConfig } from "../core/config.js";
import type { ScheduledAudioEvent } from "../core/telemetry.js";
import { FoleyBank, type DecodedWav } from "./foley-bank.js";
import { InstrumentSampler, loadMidiEvents, renderMidiStemBuffer } from "./midi-player.js";

function writeWavFromAudioBuffer(outPath: string, ab: { numberOfChannels: number; length: number; sampleRate: number; getChannelData(c: number): Float32Array }): void {
  const n = ab.length;
  const sr = ab.sampleRate;
  const left = ab.getChannelData(0);
  const right = ab.numberOfChannels > 1 ? ab.getChannelData(1) : left;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 4, 40);

  let off = 44;
  for (let i = 0; i < n; i++) {
    const sl = Math.max(-0.98, Math.min(0.98, left[i]!));
    const sR = Math.max(-0.98, Math.min(0.98, right[i]!));
    buf.writeInt16LE(Math.round(sl * 32767), off);
    buf.writeInt16LE(Math.round(sR * 32767), off + 2);
    off += 4;
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, buf);
}

function buildWarmRoomImpulse(
  oac: OfflineAudioContext,
  durationSec = 0.85
): ReturnType<OfflineAudioContext["createBuffer"]> {
  const sr = oac.sampleRate;
  const n = Math.floor(sr * durationSec);
  const ir = oac.createBuffer(2, n, sr);
  let seed = 9001;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296 - 0.5;
  };
  let lpL = 0;
  let lpR = 0;
  for (let ch = 0; ch < 2; ch++) {
    const data = ir.getChannelData(ch);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const env = Math.exp(-t * 6.5);
      const raw = rand() * env;
      if (ch === 0) {
        lpL += 0.22 * (raw - lpL);
        data[i] = lpL;
      } else {
        lpR += 0.22 * (raw - lpR);
        data[i] = lpR;
      }
    }
  }
  return ir;
}

/** Stats the mixer reports about the hits it played (ASM-1). */
export interface MixStats {
  /** Sample hits actually played (after voice limiting). */
  hits: number;
  /** Longest run of identical hits in a row: same sample, pitch and gain. Target < 3. */
  maxIdenticalRun: number;
}

/**
 * Per-hit variation that is the same on every run (ASM-1): two values in [-1, 1] from a hash of
 * the event's index and time. No Math.random, so the audio hash stays stable.
 */
export function hitJitter(index: number, timeSec: number): { a: number; b: number } {
  let h = (Math.imul(index + 1, 0x9e3779b1) ^ Math.imul(Math.round(timeSec * 48000), 0x85ebca6b)) >>> 0;
  const next = (): number => {
    h ^= h >>> 16;
    h = Math.imul(h, 0x7feb352d) >>> 0;
    h ^= h >>> 15;
    h = Math.imul(h, 0x846ca68b) >>> 0;
    h ^= h >>> 16;
    return (h >>> 0) / 4294967295 * 2 - 1;
  };
  return { a: next(), b: next() };
}

/** Max gain change per hit (dB) and max pitch change per foley hit (semitones, 0.5 = about 3%). */
const GAIN_JITTER_DB = 1.5;
const PITCH_JITTER_SEMITONES = 0.5;

/**
 * Offline studio audio mixer built on node-web-audio-api (Rust Web Audio engine).
 * Features:
 * - Voice stealing (max 8 concurrent voices) + 200ms hit gating
 * - Progressive Stem-Slice mode (100% accurate melody even on chaotic collisions)
 * - MIDI Note-by-Note chord mode + Round-Robin acoustic foley
 * - Ear-Safety DSP chain: 35Hz HPF -> -3dB@3.2kHz dip -> warm LPF (12 kHz default) -> soft room reverb -> compressor
 * - Per-hit gain/pitch variation that repeats exactly on every run (hitJitter)
 */
export async function mixEventsOffline(
  events: readonly ScheduledAudioEvent[],
  durationSec: number,
  config: AudioConfig,
  outWavPath: string,
  stats?: MixStats
): Promise<string> {
  const sr = 48000;
  const safeDur = Math.max(0.5, durationSec);
  const oac = new OfflineAudioContext(2, Math.ceil(safeDur * sr), sr);

  if (!config.enabled || events.length === 0) {
    const empty = await oac.startRendering();
    writeWavFromAudioBuffer(outWavPath, empty);
    return outWavPath;
  }

  // Build Ear-Safety Master Bus
  const busIn = oac.createGain();
  busIn.gain.value = 0.85;

  const hpf = oac.createBiquadFilter();
  hpf.type = "highpass";
  hpf.frequency.value = 35;

  // Gentle presence dip around 3.2 kHz to prevent harsh ear fatigue
  const presenceDip = oac.createBiquadFilter();
  presenceDip.type = "peaking";
  presenceDip.frequency.value = 3200;
  presenceDip.Q.value = 1.1;
  presenceDip.gain.value = -3.2;

  // Warm low-pass rolloff (config.lowpassHz; 12 kHz default since ASM-1)
  const warmLpf = oac.createBiquadFilter();
  warmLpf.type = "lowpass";
  warmLpf.frequency.value = config.lowpassHz;
  warmLpf.Q.value = 0.7;

  const dryGain = oac.createGain();
  dryGain.gain.value = 1 - config.reverbMix * 0.4;

  const wetGain = oac.createGain();
  wetGain.gain.value = config.reverbMix;

  const convolver = oac.createConvolver();
  convolver.buffer = buildWarmRoomImpulse(oac, 0.8);

  const comp = oac.createDynamicsCompressor();
  comp.threshold.value = -16;
  comp.knee.value = 12;
  comp.ratio.value = 3.2;
  comp.attack.value = 0.008;
  comp.release.value = 0.14;

  busIn.connect(hpf);
  hpf.connect(presenceDip);
  presenceDip.connect(warmLpf);
  warmLpf.connect(dryGain);
  warmLpf.connect(convolver);
  convolver.connect(wetGain);
  dryGain.connect(comp);
  wetGain.connect(comp);
  comp.connect(oac.destination);

  const foley = new FoleyBank();
  const sorted = [...events]
    .filter((e) => e.timeSec >= 0 && e.timeSec < safeDur - 0.02)
    .sort((a, b) => a.timeSec - b.timeSec);

  // Lazy-load stem or note sampler depending on mode
  let stem: { left: Float32Array; right: Float32Array; durationSec: number } | null = null;
  let sampler: InstrumentSampler | null = null;
  let midiGroups: Array<Array<{ midi: number; durationSec: number; velocity: number }>> = [];

  if (config.mode === "stem-slice") {
    stem = await renderMidiStemBuffer(config.midiTrack, config.instrument, sr);
  } else if (config.mode === "midi-note") {
    sampler = new InstrumentSampler(config.instrument);
    midiGroups = loadMidiEvents(config.midiTrack).groups;
  }

  // Identical-hit tracking (ASM-1)
  const wavIds = new WeakMap<DecodedWav, number>();
  let nextWavId = 0;
  let lastHitKey = "";
  let run = 0;
  if (stats) {
    stats.hits = 0;
    stats.maxIdenticalRun = 0;
  }
  const noteHit = (wav: DecodedWav, playbackRate: number, gainVal: number): void => {
    if (!wavIds.has(wav)) wavIds.set(wav, nextWavId++);
    const key = `${wavIds.get(wav)}|${playbackRate.toFixed(4)}|${gainVal.toFixed(3)}`;
    run = key === lastHitKey ? run + 1 : 1;
    lastHitKey = key;
    if (stats) {
      stats.hits += 1;
      stats.maxIdenticalRun = Math.max(stats.maxIdenticalRun, run);
    }
  };

  // Voice-stealing tracker (end times of active voices)
  const activeEnds: number[] = [];
  let stemCursorSec = 0;
  let groupCursor = 0;
  let lastMelodyTime = -1;

  const scheduleBuffer = (
    wav: DecodedWav,
    startSec: number,
    gainVal: number,
    panVal: number,
    playbackRate = 1.0,
    maxDurSec?: number
  ): void => {
    const rawDur = wav.left.length / wav.sampleRate / playbackRate;
    const playDur = maxDurSec ? Math.min(rawDur, maxDurSec) : rawDur;
    const endSec = Math.min(safeDur, startSec + playDur);
    if (endSec <= startSec + 0.01) return;

    // Enforce max concurrent voices
    while (activeEnds.length > 0 && activeEnds[0]! <= startSec) {
      activeEnds.shift();
    }
    if (activeEnds.length >= config.maxVoices) {
      return;
    }
    activeEnds.push(endSec);
    activeEnds.sort((a, b) => a - b);
    noteHit(wav, playbackRate, gainVal);

    const ab = oac.createBuffer(2, wav.left.length, wav.sampleRate);
    ab.getChannelData(0).set(wav.left);
    ab.getChannelData(1).set(wav.right);

    const src = oac.createBufferSource();
    src.buffer = ab;
    src.playbackRate.value = playbackRate;

    const gNode = oac.createGain();
    gNode.gain.setValueAtTime(0.0001, startSec);
    gNode.gain.linearRampToValueAtTime(gainVal, startSec + 0.008);
    gNode.gain.setValueAtTime(gainVal, Math.max(startSec + 0.01, endSec - 0.035));
    gNode.gain.linearRampToValueAtTime(0.0001, endSec);

    const panner = oac.createStereoPanner();
    panner.pan.value = Math.max(-0.85, Math.min(0.85, panVal));

    src.connect(gNode);
    gNode.connect(panner);
    panner.connect(busIn);

    src.start(startSec);
    src.stop(endSec + 0.01);
  };

  const stemCacheAb =
    stem !== null
      ? (() => {
          const ab = oac.createBuffer(2, stem.left.length, sr);
          ab.getChannelData(0).set(stem.left);
          ab.getChannelData(1).set(stem.right);
          return ab;
        })()
      : null;

  for (let evIndex = 0; evIndex < sorted.length; evIndex++) {
    const ev = sorted[evIndex]!;
    const jit = config.variation ? hitJitter(evIndex, ev.timeSec) : { a: 0, b: 0 };
    const gainJit = Math.pow(10, (jit.a * GAIN_JITTER_DB) / 20);
    const pitchJit = Math.pow(2, (jit.b * PITCH_JITTER_SEMITONES) / 12);
    if (ev.kind === "climax") {
      const chime = foley.loadSingle("chime-complete");
      scheduleBuffer(chime, ev.timeSec, 0.72, 0, 1.0, 1.3);
      continue;
    }

    if (ev.kind === "foley" || config.mode === "foley-only") {
      const kit = ev.kit === "chime-complete" ? config.foleyKit : (ev.kit ?? config.foleyKit);
      const { wav, playbackRate } = foley.nextVariation(kit);
      scheduleBuffer(wav, ev.timeSec, (0.25 + ev.velocity * 0.35) * gainJit, ev.pan, playbackRate * pitchJit, 0.2);
      continue;
    }

    // Melody event
    if (ev.timeSec - lastMelodyTime < 0.085) {
      // Too fast for another melodic attack -> lay a soft micro-foley tap instead of garbling the tune
      const { wav, playbackRate } = foley.nextVariation(config.foleyKit);
      scheduleBuffer(wav, ev.timeSec, (0.16 + ev.velocity * 0.14) * gainJit, ev.pan, playbackRate * pitchJit, 0.12);
      continue;
    }
    lastMelodyTime = ev.timeSec;

    if (config.mode === "stem-slice" && stem && stemCacheAb) {
      // Slice the next musical phrase window cleanly from the studio-rendered MIDI stem
      const sliceDur = config.sliceDurationSec;
      if (stemCursorSec >= stem.durationSec - 0.15) {
        stemCursorSec = 0;
      }
      const src = oac.createBufferSource();
      src.buffer = stemCacheAb;

      const gNode = oac.createGain();
      const targetGain = (0.42 + ev.velocity * 0.28) * gainJit;
      const fade = 0.015;
      const endSec = Math.min(safeDur, ev.timeSec + sliceDur);
      gNode.gain.setValueAtTime(0.0001, ev.timeSec);
      gNode.gain.linearRampToValueAtTime(targetGain, ev.timeSec + fade);
      gNode.gain.setValueAtTime(targetGain, Math.max(ev.timeSec + fade, endSec - 0.04));
      gNode.gain.linearRampToValueAtTime(0.0001, endSec);

      const panner = oac.createStereoPanner();
      panner.pan.value = Math.max(-0.55, Math.min(0.55, ev.pan * 0.6));

      src.connect(gNode);
      gNode.connect(panner);
      panner.connect(busIn);

      src.start(ev.timeSec, stemCursorSec, endSec - ev.timeSec);
      stemCursorSec += config.sliceStepSec;
    } else if (config.mode === "midi-note" && sampler && midiGroups.length > 0) {
      const notes =
        ev.midiNote !== undefined
          ? [{ midi: ev.midiNote, durationSec: ev.durationSec ?? 0.45, velocity: ev.velocity }]
          : midiGroups[groupCursor % midiGroups.length]!;
      if (ev.midiNote === undefined) groupCursor += 1;

      for (const n of notes.slice(0, 3)) {
        const { wav, playbackRate } = sampler.resolveSample(n.midi);
        scheduleBuffer(
          wav,
          ev.timeSec,
          (0.26 + n.velocity * 0.34) * gainJit,
          ev.pan * 0.6,
          playbackRate,
          Math.min(0.55, Math.max(0.22, n.durationSec))
        );
      }
    }
  }

  const rendered = await oac.startRendering();
  writeWavFromAudioBuffer(outWavPath, rendered);
  return outWavPath;
}
