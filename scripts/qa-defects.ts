/**
 * QUA-3 defect-injection kit.
 *   npx tsx scripts/qa-defects.ts <clean.mp4> [more.mp4 ...] [--out <dir>] [--report <dir>] [--only id,id] [--force]
 * Bad copies go to --out (default <studio>/qa/defects/). The report (qa-defects.md + .json)
 * goes to --report (default: --out). Exit 1 when a check misses its own defect on any clip.
 * Skipped targets (clip too short, no audio) are printed but do not fail the run. Other errors
 * exit with their code's exit (2 user, 5 tool).
 */
import fs from "node:fs";
import path from "node:path";

import { studioDir } from "../src/cli/doctor.js";
import { exitCodeFor, MfError, toErrorInfo } from "../src/core/errors.js";
import { DEFECTS, reportMarkdown, runKit, type ClipResult } from "../src/qa/defects.js";

const argv = process.argv.slice(2);
const opt = (name: string) => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const force = argv.includes("--force");
if (force) argv.splice(argv.indexOf("--force"), 1);
const out = path.resolve(opt("--out") ?? path.join(studioDir(), "qa", "defects"));
const reportDir = path.resolve(opt("--report") ?? out);
const only = opt("--only")?.split(",");

/** All targets with one outcome, as "clip defect check" lines. */
const withOutcome = (results: ClipResult[], outcome: string) =>
  results.flatMap((r) =>
    Object.entries(r.defects).flatMap(([d, v]) =>
      Object.entries(v.targets)
        .filter(([, t]) => t.outcome === outcome)
        .map(([check, t]) => `${r.clip} ${d} ${check}${t.why ? ` (${t.why})` : ""}`),
    ),
  );

try {
  if (!argv.length) throw new MfError("E_USAGE", "no clean clip given", "npx tsx scripts/qa-defects.ts <clean.mp4> [more.mp4 ...]");
  const unknown = (only ?? []).filter((id) => !DEFECTS.some((d) => d.id === id));
  if (unknown.length) throw new MfError("E_USAGE", `unknown defect id: ${unknown.join(", ")}`, `use ids from: ${DEFECTS.map((d) => d.id).join(", ")}`);
  const names = argv.map((c) => path.basename(c));
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) throw new MfError("E_USAGE", `two clean clips are both named ${dup}`, "rename one; the report labels clips by file name");
  const results: ClipResult[] = [];
  for (const clip of argv) {
    const t0 = Date.now();
    results.push(await runKit(path.resolve(clip), out, { ...(only ? { only } : {}), force }));
    console.error(`${path.basename(clip)}: ${Math.round((Date.now() - t0) / 1000)} s`);
  }
  fs.mkdirSync(reportDir, { recursive: true });
  fs.writeFileSync(path.join(reportDir, "qa-defects.md"), reportMarkdown(results));
  const slim = results.map((r) => ({
    clip: r.clip,
    clean_fails: r.clean.checks.filter((c) => c.result === "fail").map((c) => ({ id: c.id, value: c.value })),
    defects: Object.fromEntries(Object.entries(r.defects).map(([k, v]) => [k, { targets: v.targets, side_effects: v.side_effects }])),
  }));
  fs.writeFileSync(path.join(reportDir, "qa-defects.json"), JSON.stringify(slim, null, 2) + "\n");
  console.log(`report: ${path.join(reportDir, "qa-defects.md")}`);
  const skipped = withOutcome(results, "skip");
  if (skipped.length) console.log(`skipped:\n  ${skipped.join("\n  ")}`);
  const missed = withOutcome(results, "missed");
  if (missed.length) {
    console.log(`missed:\n  ${missed.join("\n  ")}`);
    process.exitCode = 1;
  }
} catch (err) {
  const e = toErrorInfo(err);
  console.error(`${e.code}: ${e.message}\n  hint: ${e.hint}`);
  process.exitCode = exitCodeFor(e.code);
}
