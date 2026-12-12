/**
 * Shared parts of the file contracts (P-1). Every contract file carries `schema` (its name) and
 * `version` (semver). A reader accepts only the major versions it knows; an unknown major is
 * rejected before the fields are checked (architecture 7, "unknown major version means reject").
 *
 * Contracts use zod v4 (bundled in the zod 3.25 package as "zod/v4") because it exports JSON
 * Schema without a new dependency. The rest of the code base still uses the zod v3 API.
 */
import { z } from "zod/v4";

export const CONTRACT_VERSION = "0.1.0";
export const SUPPORTED_MAJORS = [0] as const;

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/** `schema` + `version` fields for a contract named `name`. */
export function header<N extends string>(name: N) {
  return {
    schema: z.literal(name).describe("Contract name"),
    version: z.string().regex(SEMVER).describe(`Semver; supported majors: ${SUPPORTED_MAJORS.join(", ")}`),
  };
}

export const IsoTime = z.iso.datetime({ offset: true }).describe("ISO 8601 time with offset");
export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/).describe("sha256, lowercase hex");
export const Scalar = z.union([z.string(), z.number(), z.boolean()]);

export function majorOf(version: unknown): number | null {
  if (typeof version !== "string") return null;
  const m = SEMVER.exec(version);
  return m ? Number(m[1]) : null;
}
