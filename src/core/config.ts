import { theme } from "../render/channel-theme.js";
import { z } from "zod";

export const AudioModeSchema = z.enum(["stem-slice", "midi-note", "foley-only"]);
export type AudioMode = z.infer<typeof AudioModeSchema>;

export const AudioConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: AudioModeSchema.default("stem-slice"),
  midiTrack: z.string().default("fur-elise"),
  instrument: z.enum(["felt-piano", "wooden-marimba", "kalimba"]).default("felt-piano"),
  foleyKit: z.enum(["wood-knock", "glass-marble", "felt-pop", "soft-thud"]).default("felt-pop"),
  sliceDurationSec: z.number().min(0.08).max(0.5).default(0.21),
  sliceStepSec: z.number().min(0.08).max(0.45).default(0.18),
  lowpassHz: z.number().min(2000).max(16000).default(12000),
  maxVoices: z.number().int().min(1).max(16).default(8),
  reverbMix: z.number().min(0).max(0.6).default(0.14),
  targetLufs: z.number().min(-24).max(-9).default(-14),
  /** Per-hit gain/pitch variation (ASM-1); same on every run. */
  variation: z.boolean().default(true),
});

export const RenderConfigSchema = z.object({
  width: z.number().int().positive().default(1080),
  height: z.number().int().positive().default(1920),
  fps: z.number().int().min(15).max(120).default(60),
  tickRate: z.number().int().min(60).max(480).default(120),
  maxDurationSec: z.number().positive().max(180).default(32),
  postClimaxHoldSec: z.number().min(0).max(5.0).default(2.0),
  seed: z.number().int().default(42),
  supersample: z.number().min(1).max(2).default(1),
  msaa: z.number().int().min(0).max(8).default(4),
  crf: z.number().int().min(10).max(32).default(17),
  background: z.string().default(theme.bg),
  audio: AudioConfigSchema.default({}),
  sceneParams: z.record(z.unknown()).default({}),
});

export type AudioConfig = z.infer<typeof AudioConfigSchema>;
export type RenderConfig = z.infer<typeof RenderConfigSchema>;

export const ChapterConfigSchema = z.object({
  scene: z.string(),
  title: z.string(),
  hook: z.string(),
  accentColor: z.string().optional(),
  seed: z.number().int().optional(),
  maxDurationSec: z.number().positive().default(30),
  audio: AudioConfigSchema.partial().optional(),
  sceneParams: z.record(z.unknown()).optional(),
});

export type ChapterConfig = z.infer<typeof ChapterConfigSchema>;

export const CompilationConfigSchema = z.object({
  slug: z.string().min(2),
  aspect: z.enum(["16:9", "9:16"]).default("16:9"),
  chapters: z.array(ChapterConfigSchema).min(1),
  transitionSec: z.number().min(0.1).max(0.6).default(0.3),
  audioCrossfadeSec: z.number().min(0.05).max(0.4).default(0.15),
});

export type CompilationConfig = z.infer<typeof CompilationConfigSchema>;
