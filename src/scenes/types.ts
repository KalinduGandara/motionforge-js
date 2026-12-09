import type { RenderConfig } from "../core/config.js";
import type { SeededRNG } from "../core/rng.js";
import type { ScheduledAudioEvent } from "../core/telemetry.js";
import type { Canvas2DLike } from "../render/renderer.js";

export interface SceneContext {
  readonly config: RenderConfig;
  readonly rng: SeededRNG;
  /** World-space width/height centered at (0,0) in logical 1080-base reference units. */
  readonly viewWidth: number;
  readonly viewHeight: number;
  emitAudio(event: ScheduledAudioEvent): void;
}

export interface SceneSnapshot {
  fillRatio: number;
  count: number;
  metricLabel: string;
  isComplete: boolean;
  climaxReached: boolean;
}

export interface MotionScene {
  readonly id: string;
  readonly title: string;
  readonly loopPeriodSec?: number;
  readonly defaultHook: string;
  readonly accentColor: string;
  readonly defaultAudio?: Partial<RenderConfig["audio"]>;

  setup(ctx: SceneContext): Promise<void> | void;
  step(dt: number, simTime: number): void;
  draw(gfx: Canvas2DLike, simTime: number): void;
  getSnapshot(): SceneSnapshot;
  dispose?(): void;
}
