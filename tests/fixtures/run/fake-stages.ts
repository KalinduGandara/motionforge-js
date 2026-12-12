/**
 * Fake stage table for the AGE-4 tests: idea -> brief -> novelty.
 * idea reads `type`, brief reads `params` and runs `sleep FAKE_SLEEP` as a real subprocess
 * (default 0), novelty reads `theme` only. Each writes small deterministic files.
 * Run as a script (`tsx fake-stages.ts start <scene> <id>` or `resume <id>`) it exits with the
 * mf exit code, so a test can kill it mid-stage.
 */
import fs from "node:fs";
import path from "node:path";
import { exitCodeFor, toErrorInfo } from "../../../src/core/errors.js";
import { resumeRun, startRun, type StageDef } from "../../../src/run/orchestrator.js";
import { runProcess } from "../../../src/run/stages.js";

/** Counts of real stage runs in this process, by name. */
export const calls: Record<string, number> = {};

function write(dir: string, file: string, data: unknown) {
  fs.writeFileSync(path.join(dir, file), JSON.stringify(data) + "\n");
}

export const FAKE_STAGES: StageDef[] = [
  {
    name: "idea",
    deps: [],
    inputs: (s) => ({ type: s.type }),
    async run(ctx) {
      calls.idea = (calls.idea ?? 0) + 1;
      write(ctx.workDir, "idea.json", { type: ctx.scene.type });
    },
  },
  {
    name: "brief",
    deps: ["idea"],
    inputs: (s) => ({ params: s.params }),
    async run(ctx) {
      calls.brief = (calls.brief ?? 0) + 1;
      const sec = process.env.FAKE_SLEEP ?? "0";
      if (sec !== "0") await runProcess("sleep", [sec], { cwd: ctx.workDir, logFile: path.join(ctx.workDir, "log.txt"), signal: ctx.signal });
      write(ctx.workDir, "brief.json", { params: ctx.scene.params });
      if (process.env.FAKE_STOP_AFTER_BRIEF) fs.writeFileSync(process.env.FAKE_STOP_AFTER_BRIEF, "");
    },
  },
  {
    name: "novelty",
    deps: ["brief"],
    inputs: (s) => ({ theme: s.theme }),
    async run(ctx) {
      calls.novelty = (calls.novelty ?? 0) + 1;
      write(ctx.workDir, "novelty.json", { theme: ctx.scene.theme });
    },
  },
];

async function main() {
  const [cmd, a, b] = process.argv.slice(2);
  try {
    if (cmd === "start") await startRun(a!, FAKE_STAGES, { id: b });
    else await resumeRun(a!, FAKE_STAGES);
    process.exitCode = 0;
  } catch (err) {
    const info = toErrorInfo(err);
    process.stderr.write(`${info.code}: ${info.message}\n`);
    process.exitCode = exitCodeFor(info.code);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main();
