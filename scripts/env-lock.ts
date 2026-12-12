/**
 * Writes env.lock.json: the exact tool versions this repo renders with (ENG-3).
 *   npm run env:lock            write env.lock.json
 *   npm run env:lock -- --check compare the current machine with env.lock.json; exit 1 on a difference
 * The file has no timestamp, so it only changes when a version changes.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const LOCK_PATH = path.join(ROOT, "env.lock.json");

function run(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], shell: process.platform === "win32" }).trim();
  } catch {
    return null;
  }
}

function firstLine(text: string | null): string | null {
  return text === null ? null : text.split("\n")[0].trim();
}

function readJson(file: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(file, "utf-8"));
}

function collect(): Record<string, unknown> {
  const pkg = readJson(path.join(ROOT, "package.json"));
  const names = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})].sort();
  const installed: Record<string, string | null> = {};
  for (const name of names) {
    const file = path.join(ROOT, "node_modules", name, "package.json");
    installed[name] = fs.existsSync(file) ? readJson(file).version : null;
  }
  const lockBytes = fs.readFileSync(path.join(ROOT, "package-lock.json"));
  return {
    schema: "env.lock",
    version: 1,
    framework: { name: pkg.name, version: pkg.version },
    platform: process.platform,
    arch: process.arch,
    node: process.versions.node,
    npm: run("npm", ["--version"]),
    ffmpeg: firstLine(run("ffmpeg", ["-hide_banner", "-version"])),
    ffprobe: firstLine(run("ffprobe", ["-hide_banner", "-version"])),
    packageLockSha256: createHash("sha256").update(lockBytes).digest("hex"),
    packages: installed,
  };
}

function diff(expected: Record<string, any>, actual: Record<string, any>, prefix = ""): string[] {
  const out: string[] = [];
  for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    const e = expected[key];
    const a = actual[key];
    if (e && a && typeof e === "object" && typeof a === "object") out.push(...diff(e, a, `${prefix}${key}.`));
    else if (JSON.stringify(e) !== JSON.stringify(a)) out.push(`${prefix}${key}: expected ${JSON.stringify(e)}, found ${JSON.stringify(a)}`);
  }
  return out;
}

const current = collect();
if (process.argv.includes("--check")) {
  if (!fs.existsSync(LOCK_PATH)) {
    console.error("env.lock.json not found; run `npm run env:lock` first");
    process.exit(1);
  }
  const problems = diff(readJson(LOCK_PATH), current);
  if (problems.length > 0) {
    console.error(`env.lock.json differs from this machine (${problems.length}):\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log("env.lock.json matches this machine");
} else {
  fs.writeFileSync(LOCK_PATH, JSON.stringify(current, null, 2) + "\n", "utf-8");
  console.log(`wrote ${path.relative(process.cwd(), LOCK_PATH) || LOCK_PATH}`);
}
