/**
 * Concept register row (ANA-2, G-24): one fingerprint per published or scheduled video, in the
 * channel's `concepts.jsonl`. The novelty gate compares a new scene's `concept` with these rows.
 * Each axis is a short kebab-case tag; the allowed tags are in `registry/concept-axes.json`
 * (extensible: add a tag there first). The tag list is checked by the novelty code, not here.
 */
import { z } from "zod/v4";
import { header } from "./common.js";

export const AXES = ["mechanism", "rule", "outcome", "look", "sound", "title_pattern"] as const;
export type Axis = (typeof AXES)[number];

const Tag = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).describe("kebab-case tag from registry/concept-axes.json");

/** The 6 axes; also the `concept` field of scene.json. */
export const ConceptAxesSchema = z.strictObject({
  mechanism: Tag.describe("What moves: bounce-hits, ring-escape, brick-break, ..."),
  rule: Tag.describe("What makes it a contest: doubling, timer, last-standing, ..."),
  outcome: Tag.describe("How it ends: escape, race-winner, survivor, ..."),
  look: Tag.describe("Theme / visual style"),
  sound: Tag.describe("Sound set"),
  title_pattern: Tag.describe("Title form: can-question, pick-a-number, which-wins, ..."),
});

export const ConceptSchema = z.strictObject({
  ...header("concept"),
  concept_id: z.string().min(1).describe("Unique id, e.g. yt-QZsuQzfPwRA or 2026-12-15_gate-drop"),
  scene: z.string().min(1).describe("Scene type"),
  title: z.string().min(1),
  status: z.enum(["live", "scheduled"]).describe("Published, or waiting for its upload date"),
  date: z.iso.date().describe("Publish date (or planned date); the gate's 'last N' is by this date"),
  video_id: z.string().min(1).optional().describe("Platform video id once known"),
  axes: ConceptAxesSchema,
  note: z.string().optional(),
});
