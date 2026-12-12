import { FixedClock } from "./clock.js";
import type { RenderConfig } from "./config.js";
import { SeededRNG } from "./rng.js";
import type { MotionScene, SceneContext } from "../scenes/types.js";
import {
  computePacing,
  pacingChecks,
  parseScoreConfig,
  scoreTrial,
  type PacingMetrics,
  type ScoreConfig,
} from "./pacing.js";

export interface FinderTrialResult {
  seed: number;
  completed: boolean;
  climaxReached: boolean;
  climaxTimeSec: number | null;
  durationSec: number;
  peakFillRatio: number;
  peakCount: number;
  score: number;
  /** Score split: old finder terms vs pacing terms (SIM-1). */
  scoreBase: number;
  scorePacing: number;
  pacing: PacingMetrics;
  /** Q-13 pass/fail per check. */
  checks: { firstEvent: boolean; quiet: boolean; payoff: boolean };
}

export interface SimulationFinderResult {
  best: FinderTrialResult;
  trials: FinderTrialResult[];
  scoreConfig: ScoreConfig;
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
    /** Partial score weights (checked; bad config throws E_SCORE_CONFIG). */
    score?: unknown;
    /** Stop at the first seed that passes every check (default true). The CLI search turns it off. */
    stopEarly?: boolean;
  }
): Promise<SimulationFinderResult> {
  const candidateCount = opts?.candidateCount ?? 10;
  const targetMin = opts?.targetMinSec ?? 19.0;
  const targetMax = opts?.targetMaxSec ?? 28.0;
  const weights = parseScoreConfig(opts?.score ?? {});
  const stopEarly = opts?.stopEarly ?? true;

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

    const eventTimes: number[] = [];
    const ctx: SceneContext = {
      config: cfg,
      rng,
      viewWidth,
      viewHeight,
      emitAudio: (ev) => {
        eventTimes.push(ev.timeSec);
      },
    };


    await scene.setup(ctx);

    let peakFill = 0;
    let peakCount = 0;
    let climaxTime: number | null = null;
    const maxTicks = Math.ceil(cfg.maxDurationSec * cfg.tickRate);
    const sampleEvery = Math.max(1, Math.round(cfg.tickRate / 60));

    for (let t = 0; t < maxTicks; t++) {
      clock.advanceTick();
      scene.step(clock.dt, clock.time);
      // Sample at 60 Hz (SIM-1; was 20 Hz), so climax and end times are within 1/60 s.
      if (t % sampleEvery === 0 || t === maxTicks - 1) {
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

    const pacing = computePacing(eventTimes, durationSec, climaxTime, cfg.postClimaxHoldSec);
    const parts = scoreTrial(
      {
        peakFill,
        completed,
        climaxReached: finalSnap.climaxReached,
        durationSec,
        targetMinSec: targetMin,
        targetMaxSec: targetMax,
        pacing,
      },
      weights
    );
    const checks = pacingChecks(pacing, weights);

    trials.push({
      seed,
      completed,
      climaxReached: finalSnap.climaxReached,
      climaxTimeSec: climaxTime !== null ? Number(climaxTime.toFixed(3)) : null,
      durationSec: Number(durationSec.toFixed(3)),
      peakFillRatio: Number(peakFill.toFixed(4)),
      peakCount,
      score: parts.total,
      scoreBase: parts.base,
      scorePacing: parts.pacing,
      pacing,
      checks,
    });

    scene.dispose?.();

    // Early exit if we found an ideal completing seed right in the sweet spot with good pacing
    const pacingOk = checks.firstEvent && checks.quiet && checks.payoff;
    if (stopEarly && pacingOk && completed && peakFill >= 0.96 && durationSec >= targetMin && durationSec <= targetMax) {
      break;
    }
  }

  trials.sort((a, b) => b.score - a.score);
  return {
    best: trials[0]!,
    trials,
    scoreConfig: weights,
  };
}
