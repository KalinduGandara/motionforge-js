/**
 * `read`: one day-3 or day-7 read of an uploaded video, typed in by the user from the platform's
 * studio (ANA-3, G-21). Rows go to `channels/<channel>/analytics/reads.jsonl` (append-only; when a
 * read is pasted again with --force, the last row for (platform, video_id, day) wins).
 * Blank fields are null, never 0. YouTube only for now (user choice 2026-12-14).
 */
import { z } from "zod/v4";
import { header, IsoTime } from "./common.js";

export const READ_VERSION = "0.1.0";

const count = z.int().min(0).nullable();
const pct = z.number().min(0).max(100).nullable();

export const ReadSchema = z.strictObject({
  ...header("read"),
  platform: z.literal("youtube"),
  video_id: z.string().min(1),
  title: z.string().nullable(),
  release: z.string().min(1).describe("Release folder (the one with release.json), relative to the channel folder"),
  day: z.union([z.literal(3), z.literal(7)]),
  uploaded_at: IsoTime,
  read_at: IsoTime.describe("When the user read the numbers"),
  age_h: z.number().min(0).describe("Hours from upload to read; at least day x 24; more than (day + 1) x 24 = a late read"),
  views: count,
  avg_view_pct: pct.describe("Average percentage viewed"),
  avg_view_s: z.number().min(0).nullable().describe("Average view duration in seconds"),
  viewed_pct: pct.describe("Shorts: 'viewed' share of viewed vs swiped away"),
  likes: count,
  comments: count,
  shares: count,
  subs_gained: z.int().nullable().describe("Subscribers gained (net, may be negative)"),
  note: z.string().nullable(),
});

export type ReadRow = z.infer<typeof ReadSchema>;
