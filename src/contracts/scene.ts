/** `scene.json`: what to render (architecture 7.1). v0 is the minimal form; SCE-3 extends it. */
import { z } from "zod/v4";
import { header, Scalar } from "./common.js";
import { ConceptAxesSchema } from "./concept.js";

export const SceneSchema = z
  .strictObject({
    ...header("scene"),
    id: z.string().min(1).optional().describe("Run id, e.g. 2026-12-20_escape-rings_s41"),
    channel: z.string().min(1).optional().describe("Channel config id"),
    type: z.string().min(1).describe("Registered scene type, e.g. escape-rings"),
    params: z.record(z.string(), Scalar).describe("Flat key/value; the keys --set k=v edits"),
    seed: z.int().min(0).optional().describe("Fixed seed"),
    seed_search: z
      .strictObject({
        count: z.int().min(1).describe("Seeds to try"),
        score_weights: z.record(z.string(), z.number()).optional(),
      })
      .optional()
      .describe("Search seeds instead of a fixed seed"),
    format: z.enum(["9:16", "16:9"]),
    fps: z.int().min(24).max(240).default(60),
    duration_s: z.number().positive().max(3600).describe("Max duration in seconds"),
    theme: z.string().min(1).describe("Theme id"),
    concept: ConceptAxesSchema.optional().describe("Fingerprint for the novelty gate (ANA-2); `mf novelty check` needs it"),
  })
  .refine((s) => (s.seed === undefined) !== (s.seed_search === undefined), {
    message: "give exactly one of seed or seed_search",
  });
