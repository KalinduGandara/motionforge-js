/**
 * Writes contracts/<name>.schema.json from the zod schemas in src/contracts (P-1).
 *   npm run contracts            write the files
 *   npm run contracts -- --check exit 1 if a file is missing or out of date
 * Python tools (release, QA) validate against these files.
 */
import fs from "node:fs";
import path from "node:path";
import { CONTRACT_NAMES, contractJsonSchema } from "../src/contracts/index.js";

const OUT = path.resolve(import.meta.dirname, "..", "contracts");
const check = process.argv.includes("--check");
let stale = 0;
fs.mkdirSync(OUT, { recursive: true });
for (const name of CONTRACT_NAMES) {
  const file = path.join(OUT, `${name}.schema.json`);
  const text = JSON.stringify(contractJsonSchema(name), null, 2) + "\n";
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : null;
  if (current === text) continue;
  if (check) {
    console.error(`out of date: contracts/${name}.schema.json (run npm run contracts)`);
    stale++;
  } else {
    fs.writeFileSync(file, text);
    console.log(`wrote contracts/${name}.schema.json`);
  }
}
if (check && stale === 0) console.log(`contracts: ${CONTRACT_NAMES.length} schema files up to date`);
process.exit(stale ? 1 : 0);
