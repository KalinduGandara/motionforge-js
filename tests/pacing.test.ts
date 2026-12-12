import { describe, expect, it } from "vitest";

import { buildMetricsFile } from "../src/core/metrics-file.js";
import {
  ScoreConfigError,
  computePacing,
  parseScoreConfig,
  scoreTrial,
  type ScoreInput,
} from "../src/core/pacing.js";
import type { SceneTelemetry } from "../src/core/telemetry.js";

describe("pacing metrics and seed score (SIM-1)", () => {
  // Acceptance: first-event and quiet-stretch values must be right. Hand-counted case:
  // events at 0.5, 1.0, 4.5 and the climax at 6.0 -> longest gap 1.0 -> 4.5 = 3.5 s.
  it("computes first event, longest quiet stretch, rate and payoff", () => {
    const p = computePacing([4.5, 0.5, 1.0, 6.0, 7.0], 8, 6.0, 2.0);
    expect(p.firstEventSec).toBe(0.5);
    expect(p.longestQuietSec).toBe(3.5);
    expect(p.eventCount).toBe(4); // the event at 7.0 is after the climax: not counted
    expect(p.eventsPerSec).toBeCloseTo(4 / 6, 3);
    expect(p.payoffFrac).toBe(0.75); // 6 / (6 + 2 s hold)
  });

  // Edge cases: no events at all, and a climax time rounded to 3 decimals (as telemetry stores it).
  it("handles no events and a rounded climax time", () => {
    const none = computePacing([], 10, null, 2);
    expect(none.firstEventSec).toBeNull();
    expect(none.longestQuietSec).toBe(10);
    expect(none.payoffFrac).toBeNull();
    expect(computePacing([1, 22.7333333], 23, 22.733, 2).eventCount).toBe(2);
  });

  // Acceptance: the score ranks a slow-start seed below a fast-start one when all else is equal.
  it("ranks a slow start below a fast start", () => {
    const w = parseScoreConfig();
    const base: Omit<ScoreInput, "pacing"> = {
      peakFill: 1, completed: true, climaxReached: true, durationSec: 22, targetMinSec: 17, targetMaxSec: 28,
    };
    const fast = scoreTrial({ ...base, pacing: computePacing([0.3, 1.5, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21], 22, 22, 2) }, w);
    const slow = scoreTrial({ ...base, pacing: computePacing([2.5, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21], 22, 22, 2) }, w);
    expect(fast.base).toBe(slow.base);
    expect(fast.total).toBeGreaterThan(slow.total);
  });

  // Acceptance: a bad score config fails with an error code (never a silent "no score").
  it("rejects a bad score config with E_SCORE_CONFIG", () => {
    for (const bad of [{ quietPenaltyy: 5 }, { quietPenalty: "high" }, { payoffMinFrac: 2 }, { quietPenalty: Number.NaN }]) {
      expect(() => parseScoreConfig(bad)).toThrow(ScoreConfigError);
    }
    try {
      parseScoreConfig({ nope: 1 });
    } catch (e) {
      expect((e as ScoreConfigError).code).toBe("E_SCORE_CONFIG");
    }
    expect(parseScoreConfig({ quietPenalty: 5 }).quietPenalty).toBe(5);
  });

  // Acceptance: metrics.json is valid against the P-1 metrics contract.
  it("builds a metrics.json that matches the metrics contract", () => {
    const tel = {
      sceneId: "escape-rings", seed: 49, actualDurationSec: 24.75, climaxTimeSec: 22.733,
      audioEvents: [{ timeSec: 0.083, kind: "foley", velocity: 0.5, pan: 0 }],
    } as unknown as SceneTelemetry;
    const m = buildMetricsFile(tel, 2);
    expect(m).toMatchObject({ schema: "metrics", first_event_s: 0.083, climax_s: 22.733, event_count: 1 });
  });
});
