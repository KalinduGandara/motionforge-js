import type { FrameworkVersion } from "./framework-version.js";

export type AudioEventKind = "melody" | "foley" | "climax";

export interface ScheduledAudioEvent {
  timeSec: number;
  kind: AudioEventKind;
  kit?: "wood-knock" | "glass-marble" | "felt-pop" | "soft-thud" | "chime-complete";
  /** Normalized impact velocity [0.1, 1.0]. */
  velocity: number;
  /** Stereo pan [-1.0, 1.0]. */
  pan: number;
  /** Optional explicit MIDI note or frequency hint for ordered scenes. */
  midiNote?: number;
  durationSec?: number;
}

export interface FrameMetricSample {
  timeSec: number;
  fillRatio: number;
  count: number;
  label?: string;
}

export interface SceneTelemetry {
  /** Framework build that made this output (ENG-3). */
  framework?: FrameworkVersion;
  channelFrame?: boolean;
  sceneId: string;
  /** Checked scene params with defaults filled (SCE-1); only on scenes with a param schema. */
  sceneParams?: Record<string, unknown>;
  title: string;
  accentColor: string;
  seed: number;
  width: number;
  height: number;
  fps: number;
  totalFrames: number;
  actualDurationSec: number;
  climaxTimeSec: number | null;
  trimEndSec: number;
  peakFillRatio: number;
  peakCount: number;
  heroBeforeTimeSec: number;
  heroAfterTimeSec: number;
  metricLabel: string;
  perFrameMetrics: FrameMetricSample[];
  audioEvents: ScheduledAudioEvent[];
  /** What the mixer played (ASM-1). */
  audioStats?: { hits: number; maxIdenticalRun: number };
}
