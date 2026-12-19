/** `runs/<id>/state.json`: run state for the orchestrator (architecture 7.2). */
import { z } from "zod/v4";
import { header, IsoTime, Sha256 } from "./common.js";
import { UsageFields } from "./usage.js";

export const STAGES = [
  "idea", "brief", "novelty", "seed_search", "render", "post", "audio",
  "export", "qa", "review", "thumb", "release_text", "pack",
] as const;

/**
 * state.json version the orchestrator writes; each step is additive, so major 0 readers still work.
 * 0.2.0 added stages[].outputs_hash; 0.3.0 added the stage name release_text (AGE-6).
 */
export const STATE_VERSION = "0.3.0";

export const StageSchema = z.strictObject({
  name: z.enum(STAGES),
  status: z.enum(["todo", "running", "done", "failed", "skipped"]),
  inputs_hash: z.string().optional().describe("Same hash as last run = skip the stage"),
  outputs: z.array(z.string()).default([]),
  outputs_hash: Sha256.optional().describe("Hash of the outputs (paths + content); a changed or deleted output means run again"),
  attempts: z.int().min(0).default(0),
  started: IsoTime.optional(),
  ended: IsoTime.optional(),
  error: z.strictObject({ code: z.string().min(1), hint: z.string() }).optional(),
});

export const StateSchema = z
  .strictObject({
    ...header("state"),
    id: z.string().min(1),
    created: IsoTime,
    framework_version: z.string().min(1),
    tool_versions: z.record(z.string(), z.string()).default({}),
    stages: z.array(StageSchema),
    critic_rounds: z.int().min(0).max(3).default(0),
    usage: z.array(z.strictObject(UsageFields)).default([]),
    stop: z.boolean().default(false),
    approvals: z.strictObject({ brief: z.boolean(), pack: z.boolean() }),
  })
  .refine((s) => new Set(s.stages.map((x) => x.name)).size === s.stages.length, {
    message: "each stage appears once",
    path: ["stages"],
  })
  .refine((s) => s.stages.every((x) => x.status !== "failed" || x.error), {
    message: "a failed stage needs an error {code, hint}",
    path: ["stages"],
  });
