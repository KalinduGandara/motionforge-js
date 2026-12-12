import { CONTRACT_VERSION } from "../contracts/common.js";
import { validateContract } from "../contracts/index.js";
import { computePacing } from "./pacing.js";
import type { SceneTelemetry } from "./telemetry.js";

/**
 * `metrics.json` (P-1 metrics contract) for one rendered run, from its telemetry (SIM-1).
 * Events are the run's sound events; pacing as in `core/pacing.ts`.
 */
export function buildMetricsFile(telemetry: SceneTelemetry, postClimaxHoldSec: number): Record<string, unknown> {
  const pacing = computePacing(
    telemetry.audioEvents.map((e) => e.timeSec),
    telemetry.actualDurationSec,
    telemetry.climaxTimeSec,
    postClimaxHoldSec
  );
  const extra: Record<string, number | string | boolean> = {
    events_per_s: pacing.eventsPerSec,
    event_source: "sound-events",
  };
  if (pacing.payoffFrac !== null) extra.payoff_frac = pacing.payoffFrac;
  const metrics = {
    schema: "metrics",
    version: CONTRACT_VERSION,
    scene_type: telemetry.sceneId,
    seed: telemetry.seed,
    duration_s: telemetry.actualDurationSec,
    event_count: pacing.eventCount,
    first_event_s: pacing.firstEventSec,
    longest_static_s: pacing.longestQuietSec,
    climax_s: pacing.climaxSec,
    extra,
  };
  const res = validateContract("metrics", metrics);
  if (!res.ok) throw new Error(`metrics.json does not match the metrics contract: ${res.errors.join("; ")}`);
  return metrics;
}
