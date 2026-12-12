/**
 * Exact tool versions this repo renders with (ENG-3). Used by `npm run env:lock` and `mf doctor`.
 * The lock has no timestamp, so it only changes when a version changes.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
export const LOCK_PATH = path.join(REPO_ROOT, "env.lock.json");

export function runTool(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], shell: process.platform === "win32" }).trim();
  } catch {
    return null;
  }
}

function firstLine(text: string | null): string | null {
  return text === null ? null : text.split("\n")[0].trim();
}

export function readJson(file: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(file, "utf-8"));
}

/** The current machine, in env.lock.json form. */
export function collectEnv(root = REPO_ROOT): Record<string, unknown> {
  const pkg = readJson(path.join(root, "package.json"));
  const names = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})].sort();
  const installed: Record<string, string | null> = {};
  for (const name of names) {
    const file = path.join(root, "node_modules", name, "package.json");
    installed[name] = fs.existsSync(file) ? readJson(file).version : null;
  }
  const lockBytes = fs.readFileSync(path.join(root, "package-lock.json"));
  return {
    schema: "env.lock",
    version: 1,
    framework: { name: pkg.name, version: pkg.version },
    platform: process.platform,
    arch: process.arch,
    node: process.versions.node,
    npm: runTool("npm", ["--version"]),
    ffmpeg: firstLine(runTool("ffmpeg", ["-hide_banner", "-version"])),
    ffprobe: firstLine(runTool("ffprobe", ["-hide_banner", "-version"])),
    packageLockSha256: createHash("sha256").update(lockBytes).digest("hex"),
    packages: installed,
  };
}

/** One line per key that differs ("a.b: expected X, found Y"). */
export function diffEnv(expected: Record<string, any>, actual: Record<string, any>, prefix = ""): string[] {
  const out: string[] = [];
  for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    const e = expected[key];
    const a = actual[key];
    if (e && a && typeof e === "object" && typeof a === "object") out.push(...diffEnv(e, a, `${prefix}${key}.`));
    else if (JSON.stringify(e) !== JSON.stringify(a)) out.push(`${prefix}${key}: expected ${JSON.stringify(e)}, found ${JSON.stringify(a)}`);
  }
  return out;
}
