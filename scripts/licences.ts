/**
 * Licence inventory (ENG-2). Single owner of registry/licences.json; REL-3 and the audio manifest only read it.
 *   npm run licences -- --update   add/refresh one record per npm package from package-lock.json
 *                                  (hand-written records for fonts, samples, music, tools, models are kept)
 *   npm run licences -- --check    exit 1 if any package or asset file is not covered, or any record
 *                                  that is in use has commercialUse "unknown" or "no"
 * This is a checklist, not legal advice.
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const FILE = path.join(ROOT, "registry", "licences.json");
const TODAY = new Date().toISOString().slice(0, 10);

type Commercial = "yes" | "no" | "unknown";
interface LicenceRecord {
  id: string;
  kind: "library" | "font" | "sample" | "music" | "tool" | "model";
  name: string;
  version?: string;
  /** Glob-like path patterns (only a trailing `*` is supported) for asset files this record covers. */
  paths?: string[];
  licence: string;
  commercialUse: Commercial;
  /** Does it end up inside a published video (pixels or sound)? */
  inOutput: boolean;
  /** false = listed but not used now (kept for history); not checked. */
  inUse: boolean;
  source: string;
  checked: string;
  evidence: string;
  note?: string;
}
interface Inventory {
  schema: "licences";
  version: 1;
  records: LicenceRecord[];
}

const OPEN_LICENCES = /^(MIT|ISC|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|0BSD|BlueOak-1\.0\.0|CC0-1\.0|Python-2\.0|\(MIT OR CC0-1\.0\))$/;

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf-8")) as T;
}

function npmRecords(): LicenceRecord[] {
  const lock = readJson<{ packages: Record<string, { version?: string; license?: unknown; dev?: boolean; optional?: boolean }> }>(
    path.join(ROOT, "package-lock.json")
  );
  const out: LicenceRecord[] = [];
  for (const [key, pkg] of Object.entries(lock.packages)) {
    if (!key) continue;
    const name = key.replace(/^.*node_modules\//, "");
    let lic: unknown = pkg.license;
    const pj = path.join(ROOT, key, "package.json");
    if (!lic && fs.existsSync(pj)) lic = readJson<{ license?: unknown }>(pj).license;
    const licence = typeof lic === "string" ? lic : typeof lic === "object" && lic && "type" in lic ? String((lic as { type: unknown }).type) : "UNKNOWN";
    let commercialUse: Commercial = "unknown";
    let note: string | undefined;
    if (OPEN_LICENCES.test(licence)) commercialUse = "yes";
    else if (/LGPL-3\.0/.test(licence)) {
      commercialUse = "yes";
      note = "LGPL: used as an unmodified library inside a local tool; nothing is distributed. Output is not covered.";
    } else if (name === "gsap") {
      commercialUse = "yes";
      note = "GSAP Standard 'No Charge' licence (2025): commercial use allowed while end users pay no fee for the product. We only render videos with it. Restriction reported for no-code visual animation builders: not our use.";
    }
    out.push({
      id: `npm:${name}`,
      kind: "library",
      name,
      version: pkg.version,
      licence,
      commercialUse,
      inOutput: false,
      inUse: true,
      source: `https://www.npmjs.com/package/${name}`,
      checked: TODAY,
      evidence: `${key}/package.json license field`,
      ...(note ? { note } : {}),
      ...(pkg.dev ? { dev: true } : {}),
      ...(pkg.optional ? { optional: true } : {}),
    } as LicenceRecord);
  }
  return out;
}

function assetFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (!e.name.startsWith(".")) out.push(path.relative(ROOT, p).split(path.sep).join("/"));
    }
  };
  const assets = path.join(ROOT, "assets");
  if (fs.existsSync(assets)) walk(assets);
  return out.sort();
}

function covers(pattern: string, file: string): boolean {
  return pattern.endsWith("*") ? file.startsWith(pattern.slice(0, -1)) : file === pattern;
}

const args = process.argv.slice(2);
const inv: Inventory = fs.existsSync(FILE) ? readJson<Inventory>(FILE) : { schema: "licences", version: 1, records: [] };

if (args.includes("--update")) {
  const manual = inv.records.filter((r) => !r.id.startsWith("npm:"));
  const old = new Map(inv.records.filter((r) => r.id.startsWith("npm:")).map((r) => [r.id, r]));
  const fresh = npmRecords().map((r) => {
    const prev = old.get(r.id);
    // Keep the old checked date when nothing changed, so the file only changes when a package does.
    return prev && prev.version === r.version && prev.licence === r.licence ? { ...r, checked: prev.checked } : r;
  });
  inv.records = [...manual, ...fresh];
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(inv, null, 2) + "\n", "utf-8");
  console.log(`wrote ${path.relative(process.cwd(), FILE)}: ${manual.length} hand-written + ${fresh.length} npm records`);
}

if (args.includes("--check") || !args.includes("--update")) {
  const problems: string[] = [];
  const ids = new Set(inv.records.map((r) => r.id));
  for (const r of npmRecords()) if (!ids.has(r.id)) problems.push(`MISSING npm package ${r.name}@${r.version} (run --update)`);
  const patterns = inv.records.flatMap((r) => (r.paths ?? []).map((p) => ({ p, r })));
  const files = assetFiles();
  for (const f of files) if (!patterns.some(({ p }) => covers(p, f))) problems.push(`MISSING asset ${f}`);
  const used = inv.records.filter((r) => r.inUse);
  for (const r of used) {
    if (r.commercialUse !== "yes") problems.push(`BLOCKING ${r.id}: commercialUse=${r.commercialUse}${r.note ? ` (${r.note})` : ""}`);
  }
  const libs = inv.records.filter((r) => r.kind === "library").length;
  console.log(`${inv.records.length} records (${libs} npm, ${inv.records.length - libs} other); ${files.length} asset files; ${problems.length} problem(s)`);
  for (const p of problems) console.log(`  ${p}`);
  process.exit(problems.length ? 1 : 0);
}
