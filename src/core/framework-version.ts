import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Which framework build made an output. Written into every render manifest. */
export interface FrameworkVersion {
  name: string;
  version: string;
  /** Git commit of the repo, or null when git is not available. */
  commit: string | null;
  /** True when the working tree had uncommitted changes at render time. */
  dirty: boolean | null;
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function git(args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: repoRoot, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

let cached: FrameworkVersion | undefined;

export function getFrameworkVersion(): FrameworkVersion {
  if (cached) return cached;
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf-8"));
  const commit = git(["rev-parse", "HEAD"]);
  const status = commit === null ? null : git(["status", "--porcelain"]);
  cached = {
    name: pkg.name,
    version: pkg.version,
    commit,
    dirty: status === null ? null : status.length > 0,
  };
  return cached;
}
