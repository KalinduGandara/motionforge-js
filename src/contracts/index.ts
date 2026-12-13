/** Contract registry: validate, describe and export the P-1 contracts. */
import { z } from "zod/v4";
import { CONTRACT_VERSION, SUPPORTED_MAJORS, majorOf } from "./common.js";
import { ConceptSchema } from "./concept.js";
import { EventsSchema } from "./events.js";
import { MetricsSchema } from "./metrics.js";
import { PackSchema } from "./pack.js";
import { QaSchema } from "./qa.js";
import { ReadSchema } from "./read.js";
import { SceneSchema } from "./scene.js";
import { StateSchema } from "./state.js";
import { UsageRowSchema } from "./usage.js";

export const CONTRACTS = {
  scene: SceneSchema,
  events: EventsSchema,
  metrics: MetricsSchema,
  qa: QaSchema,
  pack: PackSchema,
  state: StateSchema,
  usage: UsageRowSchema,
  concept: ConceptSchema,
  read: ReadSchema,
} as const;

export type ContractName = keyof typeof CONTRACTS;
export const CONTRACT_NAMES = Object.keys(CONTRACTS) as ContractName[];
export { CONTRACT_VERSION, SUPPORTED_MAJORS };

export type ValidationResult = { ok: true; data: unknown } | { ok: false; errors: string[] };

export function isContractName(name: string): name is ContractName {
  return Object.hasOwn(CONTRACTS, name);
}

/** Check `data` against contract `name`: name and major version first, then every field. */
export function validateContract(name: ContractName, data: unknown): ValidationResult {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { ok: false, errors: ["not a JSON object"] };
  }
  const rec = data as Record<string, unknown>;
  if (rec.schema !== name) {
    return { ok: false, errors: [`schema is ${JSON.stringify(rec.schema)}, expected "${name}"`] };
  }
  const major = majorOf(rec.version);
  if (major === null) return { ok: false, errors: [`version ${JSON.stringify(rec.version)} is not semver`] };
  if (!(SUPPORTED_MAJORS as readonly number[]).includes(major)) {
    return {
      ok: false,
      errors: [`unknown major version ${major} for "${name}" (supported: ${SUPPORTED_MAJORS.join(", ")})`],
    };
  }
  const parsed = CONTRACTS[name].safeParse(data);
  if (parsed.success) return { ok: true, data: parsed.data };
  return {
    ok: false,
    errors: parsed.error.issues.map((i) => `${i.path.length ? i.path.join(".") : "(root)"}: ${i.message}`),
  };
}

/** JSON Schema of a contract (input side, so fields with defaults are optional). */
export function contractJsonSchema(name: ContractName): Record<string, unknown> {
  return {
    ...z.toJSONSchema(CONTRACTS[name], { io: "input" }),
    $id: `motionforge/${name}.schema.json`,
    title: `${name} v${CONTRACT_VERSION}`,
  };
}
