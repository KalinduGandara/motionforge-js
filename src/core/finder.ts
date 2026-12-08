import { FixedClock } from "./clock.js";
import type { RenderConfig } from "./config.js";
import { SeededRNG } from "./rng.js";
import type { MotionScene, SceneContext } from "../scenes/types.js";

export interface FinderTrialResult {
  seed: number;
  completed: boolean;
  climaxReached: boolean;
  climaxTimeSec: number | null;
  durationSec: number;
  peakFillRatio: number;
  peakCount: number;
  score: number;
}

export interface SimulationFinderResult {
  best: FinderTrialResult;
  trials: FinderTrialResult[];
}

/**
 * Runs fast headless physics-only trials across candidate seeds (inspired by satisfyinglabs.com)
 * to pick a deterministic seed that genuinely fills the arena within the target duration window.
 */
export async function findBestSeed(
  createScene: () => MotionScene,
  baseConfig: RenderConfig,
  opts?: {
    candidateCount?: number;
    targetMinSec?: number;
    targetMaxSec?: number;
  }
): Promise<SimulationFinderResult> {
  const candidateCount = opts?.candidateCount ?? 10;
  const targetMin = opts?.targetMinSec ?? 19.0;
  const targetMax = opts?.targetMaxSec ?? 28.0;
  const targetMid = (targetMin + targetMax) * 0.5;

  const isPortrait = baseConfig.height >= baseConfig.width;
  const viewWidth = isPortrait ? 1080 : 1920;
  const viewHeight = isPortrait ? 1920 : 1080;

  const trials: FinderTrialResult[] = [];

  for (let offset = 0; offset < candidateCount; offset++) {
    const seed = baseConfig.seed + offset;
    const cfg: RenderConfig = { ...baseConfig, seed };
    const scene = createScene();
    const rng = new SeededRNG(seed);
    const clock = new FixedClock(cfg.tickRate, cfg.fps);

    const ctx: SceneContext = {
      config: cfg,
      rng,
      viewWidth,
      viewHeight,
      emitAudio: () => {},
    };

    await scene.setup(ctx);

    let peakFill = 0;
    let peakCount = 0;
    let climaxTime: number | null = null;
    const maxTicks = Math.ceil(cfg.maxDurationSec * cfg.tickRate);

    for (let t = 0; t < maxTicks; t++) {
      clock.advanceTick();
      scene.step(clock.dt, clock.time);
      // Sample every 12 ticks (20 Hz) for fast finder throughput
      if (t % 12 === 0 || t === maxTicks - 1) {
        const snap = scene.getSnapshot();
        if (snap.fillRatio > peakFill) peakFill = snap.fillRatio;
        if (snap.count > peakCount) peakCount = snap.count;
        if (snap.climaxReached && climaxTime === null) {
          climaxTime = clock.time;
        }
        if (snap.isComplete) {
          break;
        }
      }
    }

    const finalSnap = scene.getSnapshot();
    peakFill = Math.max(peakFill, finalSnap.fillRatio);
    peakCount = Math.max(peakCount, finalSnap.count);
    if (finalSnap.climaxReached && climaxTime === null) {
      climaxTime = clock.time;
    }

    const durationSec = clock.time;
    const completed = finalSnap.isComplete;

    // Score rewards true completion/fullness and closeness to target window [19s, 28s]
    let score = peakFill * 100;
    if (completed) score += 80;
    if (finalSnap.climaxReached) score += 40;
    if (durationSec >= targetMin && durationSec <= targetMax) {
      score += 35 - Math.abs(durationSec - targetMid) * 1.5;
    } else {
      score -= Math.abs(durationSec - targetMid) * 2.5;
    }

    trials.push({
      seed,
      completed,
      climaxReached: finalSnap.climaxReached,
      climaxTimeSec: climaxTime !== null ? Number(climaxTime.toFixed(3)) : null,
      durationSec: Number(durationSec.toFixed(3)),
      peakFillRatio: Number(peakFill.toFixed(4)),
      peakCount,
      score: Number(score.toFixed(2)),
    });

    scene.dispose?.();

    // Early exit if we found an ideal completing seed right in the sweet spot
    if (completed && peakFill >= 0.96 && durationSec >= targetMin && durationSec <= targetMax) {
      break;
    }
  }

  trials.sort((a, b) => b.score - a.score);
  return {
    best: trials[0]!,
    trials,
  };
}
