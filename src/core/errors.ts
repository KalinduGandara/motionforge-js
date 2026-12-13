/**
 * Closed list of error codes (P-2; pattern from rube's issue codes). Every error a command reports
 * has a code from this list, a message with the actual values, and a hint that names a concrete fix.
 * Using a code that is not listed is a framework bug, so MfError throws at once.
 *
 * Exit codes (`mf`): 0 ok, 2 user error, 3 gate fail, 4 budget or STOP, 5 tool failure.
 */

export const EXIT = { ok: 0, user: 2, gate: 3, budget: 4, tool: 5 } as const;
export type ExitKind = Exclude<keyof typeof EXIT, "ok">;

export const ERROR_CODES = {
  // user errors (2)
  E_USAGE: { exit: "user", about: "unknown command, option or missing argument" },
  E_FILE_NOT_FOUND: { exit: "user", about: "an input file does not exist" },
  E_JSON_PARSE: { exit: "user", about: "an input file is not valid JSON" },
  E_CONTRACT_UNKNOWN: { exit: "user", about: "no contract has this name" },
  E_CONTRACT_INVALID: { exit: "user", about: "a file does not match its contract" },
  E_SET_SYNTAX: { exit: "user", about: "--set is not key=value" },
  E_SCENE_NO_PARAMS: { exit: "user", about: "this scene takes no --set params yet" },
  E_SCENE_PARAM_UNKNOWN: { exit: "user", about: "the scene has no param with this name" },
  E_SCENE_PARAM_INVALID: { exit: "user", about: "a param value is out of range or of the wrong type" },
  E_SPEC_INVALID: { exit: "user", about: "a scene spec file is wrong" },
  E_SCORE_CONFIG: { exit: "user", about: "a seed-search score config is wrong" },
  E_SCENE_UNKNOWN: { exit: "user", about: "no scene has this id" },
  E_RUN_EXISTS: { exit: "user", about: "a run with this id already exists" },
  E_RUN_UNKNOWN: { exit: "user", about: "no run has this id" },
  E_RUN_LOCKED: { exit: "user", about: "another process is running this run now" },
  E_CONCEPT_MISSING: { exit: "user", about: "the scene has no concept, or the channel has no concept register" },
  E_CONCEPT_TAG_UNKNOWN: { exit: "user", about: "a concept tag is not in registry/concept-axes.json" },
  E_PASTE_INVALID: { exit: "user", about: "a filled analytics paste file has a bad line or value" },
  E_READ_EARLY: { exit: "user", about: "a day-3 or day-7 read was taken before its day" },
  E_READ_EXISTS: { exit: "user", about: "this day-3 or day-7 read is already stored" },
  // gate fail (3)
  E_GATE_FAILED: { exit: "gate", about: "a gating check failed" },
  // budget or STOP (4)
  E_BUDGET: { exit: "budget", about: "the run would go over its usage budget" },
  E_STOPPED: { exit: "budget", about: "a STOP file asked the run to stop" },
  E_INTERRUPTED: { exit: "budget", about: "the run got SIGTERM or SIGINT; resume it" },
  E_LIMIT_NEAR: { exit: "budget", about: "agent calls this week reached 80% of the weekly cap; resume after the reset" },
  // tool failure (5)
  E_TOOL_MISSING: { exit: "tool", about: "a required program (ffmpeg, ffprobe, node) is not found" },
  E_TOOL_FAILED: { exit: "tool", about: "a program or stage failed while running" },
  E_AGENT_FAILED: { exit: "tool", about: "an agent call (claude -p) failed, timed out or gave no JSON result" },
  E_AGENT_SCHEMA_FAIL: { exit: "tool", about: "an agent call's answer did not match its schema, also after one retry" },
  E_DOCTOR_FAILED: { exit: "tool", about: "mf doctor found a problem with this machine" },
  E_REGISTRY_DUPLICATE: { exit: "tool", about: "two plugins of one kind use the same id (framework bug)" },
  E_INTERNAL: { exit: "tool", about: "a bug in the framework (not the user's input)" },
} as const satisfies Record<string, { exit: ExitKind; about: string }>;

export type ErrorCode = keyof typeof ERROR_CODES;

export function isErrorCode(code: unknown): code is ErrorCode {
  return typeof code === "string" && Object.prototype.hasOwnProperty.call(ERROR_CODES, code);
}

export function exitCodeFor(code: ErrorCode): number {
  return EXIT[ERROR_CODES[code].exit];
}

export class MfError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly hint: string
  ) {
    if (!isErrorCode(code)) throw new Error(`unknown error code ${JSON.stringify(code)} (add it to src/core/errors.ts)`);
    super(message);
    this.name = "MfError";
  }
}

/**
 * Any thrown value as {code, message, hint}. Errors from older modules (SceneParamError,
 * ScoreConfigError) already carry a listed code and a hint; anything else is E_INTERNAL.
 */
export function toErrorInfo(err: unknown): { code: ErrorCode; message: string; hint: string } {
  if (err instanceof Error) {
    const e = err as Error & { code?: unknown; hint?: unknown };
    if (isErrorCode(e.code) && typeof e.hint === "string") return { code: e.code, message: e.message, hint: e.hint };
    return { code: "E_INTERNAL", message: err.message, hint: "this is a framework bug; report the command and the message" };
  }
  return { code: "E_INTERNAL", message: String(err), hint: "this is a framework bug; report the command and the message" };
}
