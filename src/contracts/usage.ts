/** One `usage.jsonl` row per agent call (G-28): makes the Pro budget visible. */
import { z } from "zod/v4";
import { header, IsoTime } from "./common.js";

/** usage row version the agent-call wrapper writes (0.2.0 added ok, error_code, attempt, cost_usd_est; additive). */
export const USAGE_VERSION = "0.2.0";

export const UsageFields = {
  ts: IsoTime,
  run_id: z.string().min(1).optional().describe("The video run; absent = a call outside videos (ideas, learn)"),
  stage: z.string().min(1),
  model: z.string().min(1),
  duration_s: z.number().min(0),
  tokens_in: z.int().min(0).optional().describe("Only if the CLI reports it"),
  tokens_out: z.int().min(0).optional(),
  week_share_pct: z.number().min(0).max(100).optional().describe("From /usage, if read"),
  ok: z.boolean().optional().describe("false = the call failed; it still counts against the budget"),
  error_code: z.string().min(1).optional(),
  attempt: z.int().min(1).optional().describe("1 = first try, 2 = the one retry"),
  cost_usd_est: z.number().min(0).optional().describe("The CLI's client estimate, not a bill (Pro has no per-call bill)"),
};

export const UsageRowSchema = z.strictObject({ ...header("usage"), ...UsageFields });
