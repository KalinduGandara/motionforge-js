/**
 * `pack.json`: release pack for one platform (architecture 7.5; fields match the REL-1 release
 * tool output). One file per platform folder: releases/<id>/<platform>/pack.json.
 */
import { z } from "zod/v4";
import { header, IsoTime, Sha256 } from "./common.js";

export const PackSchema = z.strictObject({
  ...header("pack"),
  platform: z.enum(["youtube", "tiktok", "instagram", "facebook"]),
  run_id: z.string().min(1).nullable(),
  concept_id: z.string().min(1).nullable(),
  framework_version: z.string().min(1).nullable(),
  qa_ref: z.string().min(1).nullable().describe("Path to qa.json"),
  files: z
    .array(
      z.strictObject({
        role: z.enum(["video", "cover", "subtitle"]),
        path: z.string().min(1),
        sha256: Sha256,
      }),
    )
    .min(1),
  title: z.string().min(1).max(100),
  description: z.string().max(5000),
  hashtags: z.array(z.string().regex(/^[^#\s]+$/)).describe("Without #"),
  pinned_comment: z.string(),
  settings: z.strictObject({
    made_for_kids: z.boolean(),
    category: z.string().optional(),
    ai_disclosure: z.strictObject({
      label_on: z.boolean(),
      reason: z.string().min(1),
    }),
    how_made: z.string().min(1),
    cover_time_s: z.number().min(0).optional(),
  }),
  licences: z
    .array(z.strictObject({ id: z.string().min(1), licence: z.string().min(1) }))
    .min(1)
    .describe("Every font, sample, track, model used (ids from registry/licences.json)"),
  upload: z.strictObject({
    planned: IsoTime,
    audience_tz: z.string().min(1),
    home_tz: z.string().min(1),
    video_id: z.string().min(1).nullable(),
    uploaded_at: IsoTime.nullable(),
  }),
});
