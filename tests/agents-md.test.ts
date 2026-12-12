import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { CONTRACT_NAMES } from "../src/contracts/index.js";
import { ERROR_CODES } from "../src/core/errors.js";

/**
 * AGE-3: AGENTS.md is the manual for agents, so it must not fall behind the code.
 * Commands are read from commander's own --help output (the CLIs run main() on import).
 */

const ROOT = path.resolve(import.meta.dirname, "..");
const DOC = fs.readFileSync(path.join(ROOT, "AGENTS.md"), "utf-8");

function help(entry: string, args: string[]): string {
  const res = spawnSync("npx", ["tsx", entry, ...args, "--help"], { cwd: ROOT, encoding: "utf-8" });
  expect(res.status, `${entry} ${args.join(" ")} --help failed: ${res.stderr}`).toBe(0);
  return res.stdout;
}

/** Command names under "Commands:" in a commander help text, without the built-in `help`. */
function commandNames(text: string): string[] {
  const block = text.split(/^Commands:\n/m)[1] ?? "";
  return [...block.matchAll(/^ {2}([a-z][\w-]*)/gm)].map((m) => m[1]!).filter((n) => n !== "help");
}

/** Every command path ("mf scene list", "mfjs render"), going into commands that have subcommands. */
function commandPaths(bin: string, entry: string, prefix: string[] = []): string[] {
  const names = commandNames(help(entry, prefix));
  return names.flatMap((name) => {
    const sub = [...prefix, name];
    const children = commandPaths(bin, entry, sub);
    return children.length ? children : [[bin, ...sub].join(" ")];
  });
}

describe("AGENTS.md matches the code (AGE-3)", () => {
  // (1) Every command and subcommand of both CLIs is named in the doc, as `mf scene list` etc.
  // Fails when a command is added without a line in AGENTS.md.
  it("lists every mf and mfjs command", () => {
    const paths = [...commandPaths("mf", "src/cli/mf.ts"), ...commandPaths("mfjs", "src/cli.ts")];
    expect(paths).toContain("mf contract describe"); // the walk reaches subcommands
    expect(paths).toContain("mfjs render");
    const missing = paths.filter((p) => !DOC.includes(`\`${p}`));
    expect(missing, `add these commands to AGENTS.md: ${missing.join(", ")}`).toEqual([]);
  }, 60_000);

  // (2) Every error code from the closed list has a row in the error table.
  it("lists every error code", () => {
    const missing = Object.keys(ERROR_CODES).filter((c) => !DOC.includes(`| \`${c}\` |`));
    expect(missing, `add these error codes to AGENTS.md: ${missing.join(", ")}`).toEqual([]);
  });

  // (3) Every contract has a row in the contract table (so `mf contract describe <name>` is findable).
  it("lists every contract", () => {
    const missing = CONTRACT_NAMES.filter((c) => !DOC.includes(`| \`${c}\` |`));
    expect(missing, `add these contracts to AGENTS.md: ${missing.join(", ")}`).toEqual([]);
  });

  // (4) The budget table and the live-tool edit rule are present (plan AGE-3).
  it("has the budget table and the live-tool edit rule", () => {
    expect(DOC).toMatch(/^### Budget$/m);
    expect(DOC).toMatch(/^\| Agent calls per video \| 3 /m);
    expect(DOC).toMatch(/^\| Stop rule \| /m);
    expect(DOC).toMatch(/^### Live-tool edit rule$/m);
    expect(DOC).toContain("**one per session**");
    expect(DOC).toContain("2 days before a planned upload");
  });

  // The repo CLAUDE.md is one line that points to AGENTS.md.
  it("CLAUDE.md is one line pointing to AGENTS.md", () => {
    const lines = fs.readFileSync(path.join(ROOT, "CLAUDE.md"), "utf-8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("@AGENTS.md");
  });
});
