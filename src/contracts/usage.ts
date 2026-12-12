/** One `usage.jsonl` row per agent call (G-28): makes the Pro budget visible. */
import { z } from "zod/v4";
import { header, IsoTime } from "./common.js";

export const UsageFields = {
  ts: IsoTime,
  run_id: z.string().min(1).optional(),
  stage: z.string().min(1),
  model: z.string().min(1),
  duration_s: z.number().min(0),
  tokens_in: z.int().min(0).optional().describe("Only if the CLI reports it"),
  tokens_out: z.int().min(0).optional(),
  week_share_pct: z.number().min(0).max(100).optional().describe("From /usage, if read"),
};

export const UsageRowSchema = z.strictObject({ ...header("usage"), ...UsageFields });
