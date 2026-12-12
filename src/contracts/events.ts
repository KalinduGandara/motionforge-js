/**
 * `events.json`: the sim output, the only events file a scene or backend writes
 * (engineering-foundation 4.0.1). `sound-events.json` is derived from it by the audio engine.
 */
import { z } from "zod/v4";
import { header } from "./common.js";

export const EventSchema = z.strictObject({
  id: z.int().min(0).describe("Unique within the file"),
  t: z.number().min(0).describe("Time in seconds"),
  class: z.string().min(1).describe("Event class, e.g. bounce, gate, break"),
  intensity: z.number().min(0).max(1),
  material: z.string().min(1).describe("e.g. wood, glass, metal"),
  x: z.number().describe("Scene px"),
  y: z.number().describe("Scene px"),
  pitch_hint: z.number().optional().describe("Optional pitch hint (MIDI note number)"),
});

export const EventsSchema = z
  .strictObject({
    ...header("events"),
    width: z.int().positive().describe("Scene width in px"),
    height: z.int().positive().describe("Scene height in px"),
    events: z.array(EventSchema),
  })
  .refine((f) => f.events.every((e, i) => i === 0 || e.t >= f.events[i - 1]!.t), {
    message: "events must be sorted by t",
    path: ["events"],
  })
  .refine((f) => new Set(f.events.map((e) => e.id)).size === f.events.length, {
    message: "event ids must be unique",
    path: ["events"],
  });
