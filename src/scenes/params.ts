import fs from "node:fs";
import { z } from "zod";

/**
 * Typed scene params (SCE-1). One strict schema per scene type that takes params.
 * Defaults are the values the live Shorts used, so no params = the same video as before.
 * SCE-3 replaces this with scene spec v1 (registry entries, mf scene describe).
 */

export const SCENE_PARAM_SCHEMAS = {
  "escape-rings": z
    .object({
      rings: z.number().int().min(3).max(15).default(12).describe("Number of rings (12 = live Short)"),
      gapRad: z.number().min(0.6).max(3).default(1.5).describe("Gap width per ring, radians"),
      ballSpeed: z.number().min(300).max(1400).default(760).describe("Ball speed, px/s"),
    })
    .strict(),
  "block-race": z
    .object({
      rival: z.number().int().min(2).max(100).default(20).describe("Constant ball count on the right board"),
      rounds: z.number().int().min(4).max(10).default(9).describe("Rounds before the race stops (doubling side has 2^round balls)"),
      roundSec: z.number().min(1.5).max(5).default(2.6).describe("Seconds per round"),
      ballSpeed: z.number().min(300).max(1200).default(690).describe("Ball launch speed, px/s"),
    })
    .strict(),
  "exponential-boss": z
    .object({
      hp: z.enum(["million", "billion", "trillion"]).default("trillion").describe("Boss HP: million | billion | trillion"),
      strikerSpeed: z.number().min(400).max(900).default(620).describe("Striker launch speed, px/s"),
    })
    .strict(),
  "gate-drop": z
    .object({
      gates: z.number().int().min(5).max(60).default(25).describe("Number of gates"),
      limitSec: z.number().min(8).max(60).default(25).describe("Time limit, seconds"),
    })
    .strict(),
  "orb-survivor": z
    .object({
      orbs: z.number().int().min(6).max(36).default(36).describe("Number of orbs (36 = layout maximum)"),
      ringSpeed: z.number().min(0.8).max(2.5).default(1.55).describe("Ring spin, radians/s"),
    })
    .strict(),
} as const;

export type ParamSceneId = keyof typeof SCENE_PARAM_SCHEMAS;
export type SceneParamsOf<K extends ParamSceneId> = z.infer<(typeof SCENE_PARAM_SCHEMAS)[K]>;

export type SceneParamErrorCode =
  | "E_SET_SYNTAX"
  | "E_SCENE_NO_PARAMS"
  | "E_SCENE_PARAM_UNKNOWN"
  | "E_SCENE_PARAM_INVALID"
  | "E_SPEC_INVALID";

export class SceneParamError extends Error {
  constructor(
    readonly code: SceneParamErrorCode,
    message: string,
    readonly hint: string
  ) {
    super(message);
    this.name = "SceneParamError";
  }
}

export function hasParamSchema(sceneId: string): sceneId is ParamSceneId {
  return Object.prototype.hasOwnProperty.call(SCENE_PARAM_SCHEMAS, sceneId);
}

/** One line per param: "rings (int 3-15, default 12): Number of rings ...". */
export function describeSceneParams(sceneId: ParamSceneId): string[] {
  const shape = SCENE_PARAM_SCHEMAS[sceneId].shape as Record<string, z.ZodTypeAny>;
  return Object.entries(shape).map(([key, field]) => {
    const def = field as z.ZodDefault<z.ZodTypeAny>;
    const inner = def._def.innerType as z.ZodTypeAny;
    const dflt = JSON.stringify(def._def.defaultValue());
    let kind = "value";
    if (inner instanceof z.ZodNumber) {
      const checks = inner._def.checks;
      const isInt = checks.some((c) => c.kind === "int");
      const min = checks.find((c) => c.kind === "min");
      const max = checks.find((c) => c.kind === "max");
      kind = `${isInt ? "int" : "number"} ${min && "value" in min ? min.value : ""}-${max && "value" in max ? max.value : ""}`;
    } else if (inner instanceof z.ZodEnum) {
      kind = (inner._def.values as string[]).join("|");
    }
    return `${key} (${kind}, default ${dflt}): ${field.description ?? ""}`;
  });
}

function hintFor(sceneId: ParamSceneId): string {
  return `valid keys for ${sceneId}:\n  ${describeSceneParams(sceneId).join("\n  ")}`;
}

/** Parses "key=value" pairs. Values are read as JSON (10, 1.5, true), else kept as text (trillion). */
export function parseSetArgs(pairs: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    const key = eq > 0 ? pair.slice(0, eq).trim() : "";
    const raw = eq > 0 ? pair.slice(eq + 1).trim() : "";
    if (!key || raw === "") {
      throw new SceneParamError("E_SET_SYNTAX", `--set '${pair}' is not key=value`, "use --set key=value, for example --set rings=10");
    }
    let value: unknown = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      value = raw;
    }
    out[key] = value;
  }
  return out;
}

/**
 * Checks params against the scene's schema and fills defaults.
 * A scene without a schema accepts only an empty object.
 */
export function resolveSceneParams(sceneId: string, params: Record<string, unknown> = {}): Record<string, unknown> {
  if (!hasParamSchema(sceneId)) {
    if (Object.keys(params).length === 0) return {};
    throw new SceneParamError(
      "E_SCENE_NO_PARAMS",
      `scene '${sceneId}' has no param schema yet`,
      `scenes with params: ${Object.keys(SCENE_PARAM_SCHEMAS).join(", ")}`
    );
  }
  const schema = SCENE_PARAM_SCHEMAS[sceneId];
  const known = Object.keys(schema.shape);
  const unknown = Object.keys(params).filter((k) => !known.includes(k));
  if (unknown.length > 0) {
    throw new SceneParamError(
      "E_SCENE_PARAM_UNKNOWN",
      `unknown param ${unknown.map((k) => `'${k}'`).join(", ")} for scene '${sceneId}'`,
      hintFor(sceneId)
    );
  }
  const res = schema.safeParse(params);
  if (!res.success) {
    const msg = res.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    throw new SceneParamError("E_SCENE_PARAM_INVALID", `bad param for scene '${sceneId}': ${msg}`, hintFor(sceneId));
  }
  return res.data as Record<string, unknown>;
}

/** Scene spec file (specs/*.json). Kept small on purpose; SCE-3 makes spec v1. */
export const SceneSpecFileSchema = z
  .object({
    scene: z.string().min(1),
    note: z.string().optional(),
    aspect: z.enum(["9:16", "16:9"]).optional(),
    seed: z.number().int().optional(),
    durationSec: z.number().positive().max(180).optional(),
    params: z.record(z.unknown()).default({}),
  })
  .strict();

export type SceneSpecFile = z.infer<typeof SceneSpecFileSchema>;

export function loadSceneSpecFile(file: string): SceneSpecFile {
  let json: unknown;
  try {
    json = JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch (e) {
    throw new SceneParamError("E_SPEC_INVALID", `cannot read spec '${file}': ${(e as Error).message}`, "a spec is a JSON file, see specs/README.md");
  }
  const res = SceneSpecFileSchema.safeParse(json);
  if (!res.success) {
    const msg = res.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    throw new SceneParamError("E_SPEC_INVALID", `bad spec '${file}': ${msg}`, "keys: scene, note, aspect, seed, durationSec, params");
  }
  return res.data;
}
