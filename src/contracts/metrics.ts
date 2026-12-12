/** `metrics.json`: numbers from one sim run (pacing for SIM-1 / QUA-2). Scenes add keys in `extra`. */
import { z } from "zod/v4";
import { header, Scalar } from "./common.js";

export const MetricsSchema = z.strictObject({
  ...header("metrics"),
  run_id: z.string().min(1).optional(),
  scene_type: z.string().min(1),
  seed: z.int().min(0),
  duration_s: z.number().positive(),
  event_count: z.int().min(0),
  first_event_s: z.number().min(0).nullable().describe("Time of the first visible event; null if none"),
  longest_static_s: z.number().min(0).describe("Longest stretch with no visible change"),
  climax_s: z.number().min(0).nullable().describe("Time of the result or ending; null if none"),
  extra: z.record(z.string(), Scalar).default({}).describe("Per-scene metrics (SCE-3/SCE-5)"),
});
