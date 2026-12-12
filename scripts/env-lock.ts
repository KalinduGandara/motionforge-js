/**
 * Writes env.lock.json: the exact tool versions this repo renders with (ENG-3).
 *   npm run env:lock            write env.lock.json
 *   npm run env:lock -- --check compare the current machine with env.lock.json; exit 1 on a difference
 * The logic lives in src/core/env-lock.ts (shared with `mf doctor`).
 */
import fs from "node:fs";
import path from "node:path";
import { LOCK_PATH, collectEnv, diffEnv, readJson } from "../src/core/env-lock.js";

const current = collectEnv();
if (process.argv.includes("--check")) {
  if (!fs.existsSync(LOCK_PATH)) {
    console.error("env.lock.json not found; run `npm run env:lock` first");
    process.exit(1);
  }
  const problems = diffEnv(readJson(LOCK_PATH), current);
  if (problems.length > 0) {
    console.error(`env.lock.json differs from this machine (${problems.length}):\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log("env.lock.json matches this machine");
} else {
  fs.writeFileSync(LOCK_PATH, JSON.stringify(current, null, 2) + "\n", "utf-8");
  console.log(`wrote ${path.relative(process.cwd(), LOCK_PATH) || LOCK_PATH}`);
}
