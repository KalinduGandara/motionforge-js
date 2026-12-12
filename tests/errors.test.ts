import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ERROR_CODES, MfError, exitCodeFor, isErrorCode, toErrorInfo } from "../src/core/errors.js";
import { SceneParamError } from "../src/scenes/params.js";

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sourceFiles(path.join(dir, e.name)) : e.name.endsWith(".ts") ? [path.join(dir, e.name)] : []
  );
}

describe("closed error-code list (P-2)", () => {
  // Acceptance: a code that is not listed is a framework bug and must fail at once.
  it("MfError with an unknown code throws", () => {
    expect(() => new MfError("E_NOT_A_CODE" as never, "m", "h")).toThrow(/unknown error code/);
    expect(new MfError("E_USAGE", "m", "h").code).toBe("E_USAGE");
  });

  // Guard: older modules (scene params, score config) use string codes; every code in src/ must be listed.
  it("every E_ code used in src/ is in the list", () => {
    const used = new Set<string>();
    for (const f of sourceFiles(path.resolve(import.meta.dirname, "..", "src"))) {
      for (const m of fs.readFileSync(f, "utf-8").matchAll(/["'`](E_[A-Z][A-Z_]+)["'`]/g)) used.add(m[1]!);
    }
    expect([...used].filter((c) => !isErrorCode(c))).toEqual([]);
  });

  // Exit codes are only 2, 3, 4 or 5; an error from an older module keeps its code, a plain Error is E_INTERNAL.
  it("maps codes to exit codes and normalises thrown values", () => {
    for (const code of Object.keys(ERROR_CODES)) expect([2, 3, 4, 5]).toContain(exitCodeFor(code as never));
    expect(toErrorInfo(new SceneParamError("E_SET_SYNTAX", "bad", "use key=value")).code).toBe("E_SET_SYNTAX");
    expect(toErrorInfo(new Error("boom"))).toMatchObject({ code: "E_INTERNAL", message: "boom" });
  });
});
