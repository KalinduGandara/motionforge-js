import fs from "node:fs";
import { z } from "zod";

/**
 * Pacing metrics and the seed-search score (SIM-1).
 * An "event" is a sound event the scene emits (hit, break, gate, climax): every visible
 * change the scenes have today comes with one. Targets are Q-13: first event <= 1.0 s,
 * no stretch over 3 s without an event, payoff in the last 30% of the video.
 */

export interface PacingMetrics {
  eventCount: number;
  /** Time of the first event; null if there is none. */
  firstEventSec: number | null;
  /** Longest stretch without an event, from 0 to the climax (or the end when there is no climax). */
  longestQuietSec: number;
  /** Events per second over the same span. */
  eventsPerSec: number;
  climaxSec: number | null;
  /** climax / video length (video = climax + post-climax hold); null without a climax. */
  payoffFrac: number | null;
}

const round3 = (n: number) => Number(n.toFixed(3));

export function computePacing(
  eventTimesSec: number[],
  runEndSec: number,
  climaxSec: number | null,
  postClimaxHoldSec: number
): PacingMetrics {
  const spanEnd = climaxSec ?? runEndSec;
  // 1 ms tolerance: telemetry stores the climax time rounded to 3 decimals.
  const times = eventTimesSec.filter((t) => t <= spanEnd + 1e-3).sort((a, b) => a - b);
  let longest = 0;
  let prev = 0;
  for (const t of [...times, spanEnd]) {
    longest = Math.max(longest, t - prev);
    prev = t;
  }
  return {
    eventCount: times.length,
    firstEventSec: times.length > 0 ? round3(times[0]!) : null,
    longestQuietSec: round3(longest),
    eventsPerSec: spanEnd > 0 ? round3(times.length / spanEnd) : 0,
    climaxSec: climaxSec === null ? null : round3(climaxSec),
    payoffFrac: climaxSec === null ? null : round3(climaxSec / (climaxSec + postClimaxHoldSec)),
  };
}

/** Score weights. Defaults keep the old finder terms and add the pacing terms. */
export const ScoreConfigSchema = z
  .object({
    // Old finder terms (unchanged values).
    fill: z.number().finite().min(0).default(100).describe("Points per 1.0 of peak fill"),
    complete: z.number().finite().min(0).default(80).describe("Points when the scene completes"),
    climax: z.number().finite().min(0).default(40).describe("Points when the climax is reached"),
    window: z.number().finite().min(0).default(35).describe("Points for a duration inside the target window"),
    windowSlope: z.number().finite().min(0).default(1.5).describe("Minus points per s away from the window middle (inside)"),
    outsideSlope: z.number().finite().min(0).default(2.5).describe("Minus points per s away from the window middle (outside)"),
    // Pacing terms (SIM-1).
    firstEventTargetSec: z.number().finite().positive().default(1.0).describe("Q-13: first event by this time"),
    firstEventPenalty: z.number().finite().min(0).default(20).describe("Minus points per s the first event is late"),
    noEventPenalty: z.number().finite().min(0).default(60).describe("Minus points when there is no event at all"),
    quietTargetSec: z.number().finite().positive().default(3.0).describe("Q-13: longest quiet stretch allowed"),
    quietPenalty: z.number().finite().min(0).default(15).describe("Minus points per s of quiet over the target"),
    eventRate: z.number().finite().min(0).default(2).describe("Points per event/s, up to the cap"),
    eventRateCap: z.number().finite().positive().default(6).describe("Events/s above this add nothing"),
    payoffMinFrac: z.number().finite().min(0).max(1).default(0.7).describe("Q-13: climax in the last 30% of the video"),
    payoffPenalty: z.number().finite().min(0).default(50).describe("Minus points when the climax is early or missing"),
  })
  .strict();

export type ScoreConfig = z.infer<typeof ScoreConfigSchema>;

export class ScoreConfigError extends Error {
  readonly code = "E_SCORE_CONFIG";
  constructor(
    message: string,
    readonly hint: string
  ) {
    super(message);
    this.name = "ScoreConfigError";
  }
}

function scoreHint(): string {
  return `keys: ${Object.keys(ScoreConfigSchema.shape).join(", ")} (all numbers; leave a key out for its default)`;
}

/** Checks a (partial) score config and fills defaults. Unknown keys and non-numbers fail. */
export function parseScoreConfig(input: unknown = {}): ScoreConfig {
  const res = ScoreConfigSchema.safeParse(input ?? {});
  if (!res.success) {
    const msg = res.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    throw new ScoreConfigError(`bad score config: ${msg}`, scoreHint());
  }
  return res.data;
}

export function loadScoreConfig(file: string): ScoreConfig {
  let json: unknown;
  try {
    json = JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch (e) {
    throw new ScoreConfigError(`cannot read score config '${file}': ${(e as Error).message}`, scoreHint());
  }
  return parseScoreConfig(json);
}

export interface ScoreInput {
  peakFill: number;
  completed: boolean;
  climaxReached: boolean;
  durationSec: number;
  targetMinSec: number;
  targetMaxSec: number;
  pacing: PacingMetrics;
}

export interface ScoreParts {
  base: number;
  pacing: number;
  total: number;
}

export function scoreTrial(s: ScoreInput, w: ScoreConfig): ScoreParts {
  const mid = (s.targetMinSec + s.targetMaxSec) * 0.5;
  let base = s.peakFill * w.fill;
  if (s.completed) base += w.complete;
  if (s.climaxReached) base += w.climax;
  if (s.durationSec >= s.targetMinSec && s.durationSec <= s.targetMaxSec) {
    base += w.window - Math.abs(s.durationSec - mid) * w.windowSlope;
  } else {
    base -= Math.abs(s.durationSec - mid) * w.outsideSlope;
  }

  const p = s.pacing;
  let pacing = 0;
  if (p.firstEventSec === null) pacing -= w.noEventPenalty;
  else pacing -= Math.max(0, p.firstEventSec - w.firstEventTargetSec) * w.firstEventPenalty;
  pacing -= Math.max(0, p.longestQuietSec - w.quietTargetSec) * w.quietPenalty;
  pacing += Math.min(p.eventsPerSec, w.eventRateCap) * w.eventRate;
  if (p.payoffFrac === null || p.payoffFrac < w.payoffMinFrac) pacing -= w.payoffPenalty;

  const total = base + pacing;
  if (!Number.isFinite(total)) {
    // Never a silent "no score" (B5): a NaN here means a bug or a bad config.
    throw new ScoreConfigError(`score is not a number (base ${base}, pacing ${pacing})`, scoreHint());
  }
  return { base: round2(base), pacing: round2(pacing), total: round2(total) };
}

const round2 = (n: number) => Number(n.toFixed(2));

/** Q-13 checks, for the report. */
export function pacingChecks(p: PacingMetrics, w: ScoreConfig) {
  return {
    firstEvent: p.firstEventSec !== null && p.firstEventSec <= w.firstEventTargetSec,
    quiet: p.longestQuietSec <= w.quietTargetSec,
    payoff: p.payoffFrac !== null && p.payoffFrac >= w.payoffMinFrac,
  };
}
