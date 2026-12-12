/**
 * Hashes for the run orchestrator (AGE-4): stage inputs, stage outputs and code identity.
 * Rule (architecture 7.2): same inputs_hash and unchanged outputs = skip the stage.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { REPO_ROOT } from "../core/env-lock.js";

export function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** JSON with sorted object keys, so equal values always give the same text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]]))
      : v
  );
}

export function fileSha256(file: string): string {
  const h = createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(1 << 20);
    let n: number;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest("hex");
}

/** All files under `dir`, as paths relative to `base`, sorted. */
export function listFiles(dir: string, base: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(path.relative(base, p).split(path.sep).join("/"));
    }
  };
  walk(dir);
  return out.sort();
}

/** Hash of a list of files (relative to `base`): paths and contents. A missing file gives null. */
export function outputsHash(files: string[], base: string): string | null {
  const parts: string[] = [];
  for (const f of [...files].sort()) {
    const abs = path.join(base, f);
    if (!fs.existsSync(abs)) return null;
    parts.push(`${f}\0${fileSha256(abs)}`);
  }
  return sha256(parts.join("\n"));
}

export interface CodeIdentity {
  commit: string | null;
  /** null when clean; else a hash of the uncommitted changes (diff + untracked files). */
  dirty: string | null;
}

let cachedCode: CodeIdentity | undefined;

function git(args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 << 20 });
  } catch {
    return null;
  }
}

/**
 * Which code would run a stage (user choice, AGE-4): the git commit plus the uncommitted changes.
 * Any new commit or local edit makes stages run again, so a render is never reused across code.
 */
export function codeIdentity(): CodeIdentity {
  if (cachedCode) return cachedCode;
  const commit = git(["rev-parse", "HEAD"])?.trim() ?? null;
  let dirty: string | null = null;
  if (commit !== null) {
    const diff = git(["diff", "HEAD", "--binary"]) ?? "";
    const untracked = (git(["ls-files", "--others", "--exclude-standard", "-z"]) ?? "").split("\0").filter(Boolean).sort();
    if (diff || untracked.length) {
      const parts = [diff, ...untracked.map((f) => `${f}\0${fileSha256(path.join(REPO_ROOT, f))}`)];
      dirty = sha256(parts.join("\n"));
    }
  }
  cachedCode = { commit, dirty };
  return cachedCode;
}
