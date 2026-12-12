/**
 * One output shape for every `mf` command (P-2).
 * --json: exactly one JSON object on stdout: {ok, data, error}; error is {code, message, hint} or null.
 * Without --json: data as readable text on stdout, errors as "code: message (hint: ...)" on stderr.
 * The exit code comes from the error code (src/core/errors.ts).
 */
import { EXIT, exitCodeFor, toErrorInfo } from "../core/errors.js";

export interface Envelope<T = unknown> {
  ok: boolean;
  data: T | null;
  error: { code: string; message: string; hint: string } | null;
}

export interface Output {
  json: boolean;
  /** Human text for data; ignored in --json mode. */
  text?: (data: any) => string;
}

export function emitOk(out: Output, data: unknown): number {
  const env: Envelope = { ok: true, data, error: null };
  if (out.json) process.stdout.write(JSON.stringify(env) + "\n");
  else process.stdout.write((out.text ? out.text(data) : JSON.stringify(data, null, 2)) + "\n");
  return EXIT.ok;
}

/** Report an error; `data` may carry partial results (for example doctor's checks). */
export function emitError(out: Output, err: unknown, data: unknown = null): number {
  const info = toErrorInfo(err);
  const env: Envelope = { ok: false, data, error: info };
  if (out.json) {
    process.stdout.write(JSON.stringify(env) + "\n");
  } else {
    if (data !== null && out.text) process.stdout.write(out.text(data) + "\n");
    process.stderr.write(`${info.code}: ${info.message}\n  hint: ${info.hint}\n`);
  }
  return exitCodeFor(info.code);
}
