#!/usr/bin/env -S npx tsx
/**
 * `mf`: the framework CLI (P-2). Form: `mf <noun> <verb> [args] [--json]`.
 * Every command returns one envelope (src/cli/envelope.ts) and an exit code from src/core/errors.ts:
 * 0 ok, 2 user error, 3 gate fail, 4 budget or STOP, 5 tool failure.
 * The older `mfjs` command (src/cli.ts) stays as it is; its commands move here milestone by milestone.
 */
import fs from "node:fs";
import path from "node:path";
import { Command, CommanderError } from "commander";

import { CONTRACT_NAMES, contractJsonSchema, isContractName, validateContract } from "../contracts/index.js";
import { MfError } from "../core/errors.js";
import { registry } from "../scene/registry.js";
import { listScenes } from "../scenes/index.js";
import { describeSceneParams, hasParamSchema } from "../scenes/params.js";
import { auditGaps, loadState, readAudit, resumeRun, runDir, startRun, type RunResult, type RunState } from "../run/orchestrator.js";
import { RUN_STAGES } from "../run/stages.js";
import { checkNovelty, loadRegister, loadVocabulary, registerFromChannel, type NoveltyResult } from "../concept/novelty.js";
import { analyze, DEFAULT_SAFE_BOX } from "../qa/analyze.js";
import { buildReport, safeBoxFromPlatforms, type QaReport } from "../qa/checks.js";
import { runDoctor, type DoctorCheck } from "./doctor.js";
import { emitError, emitOk, type Output } from "./envelope.js";

const json = process.argv.includes("--json");

/** Run a command body (sync or async); set the exit code from its result or error. */
async function act(out: Output, body: () => unknown): Promise<void> {
  try {
    process.exitCode = emitOk(out, await body());
  } catch (err) {
    const data = err instanceof MfError && "data" in err ? (err as MfError & { data: unknown }).data : null;
    process.exitCode = emitError(out, err, data);
  }
}

function readJsonFile(file: string): unknown {
  if (!fs.existsSync(file)) throw new MfError("E_FILE_NOT_FOUND", `${file} does not exist`, "check the path");
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch (err) {
    throw new MfError("E_JSON_PARSE", `${file}: ${(err as Error).message}`, "fix the JSON syntax");
  }
}

function withData(err: MfError, data: unknown): MfError {
  return Object.assign(err, { data });
}

export function buildProgram(): Command {
  const program = new Command("mf")
    .description("motionforge framework CLI: mf <noun> <verb> [--json]")
    .option("--json", "print one JSON envelope {ok, data, error} on stdout")
    .exitOverride()
    .configureOutput({ writeErr: () => {}, writeOut: (s) => process.stdout.write(s) });

  program
    .command("doctor")
    .description("Check that this machine can render (tools, env lock, fonts, audio assets, studio folder)")
    .option("--json", "JSON envelope")
    .action(() => {
      const text = (d: { checks: DoctorCheck[]; studio: string }) =>
        d.checks.map((c) => `${c.ok ? "ok  " : "FAIL"} ${c.id.padEnd(12)} ${c.value}${c.hint ? `\n     hint: ${c.hint}` : ""}`).join("\n");
      act({ json, text }, () => {
        const res = runDoctor();
        if (!res.ok) {
          const bad = res.checks.filter((c) => !c.ok);
          throw withData(
            new MfError("E_DOCTOR_FAILED", `${bad.length} check(s) failed: ${bad.map((c) => c.id).join(", ")}`, bad[0]!.hint ?? "see the failed checks"),
            res
          );
        }
        return res;
      });
    });

  const scene = program.command("scene").description("Scenes: list");

  scene
    .command("list")
    .description("All registered scenes with title and --set params")
    .option("--json", "JSON envelope")
    .action(() => {
      type Row = { id: string; title: string; params: string[] };
      const text = (d: { scenes: Row[] }) =>
        d.scenes.map((r) => `${r.id.padEnd(22)} ${r.title}${r.params.map((p) => `\n${" ".repeat(23)}--set ${p}`).join("")}`).join("\n");
      act({ json, text }, () => {
        const scenes: Row[] = listScenes().map((s) => ({
          id: s.id,
          title: s.title,
          params: hasParamSchema(s.id) ? describeSceneParams(s.id) : [],
        }));
        return { count: registry.ids("scene").length, scenes };
      });
    });

  const contract = program.command("contract").description("Contracts: list, describe, validate");

  contract
    .command("list")
    .option("--json", "JSON envelope")
    .action(() => act({ json, text: (d: { contracts: string[] }) => d.contracts.join("\n") }, () => ({ contracts: [...CONTRACT_NAMES] })));

  const known = (name: string) => {
    if (!isContractName(name)) {
      throw new MfError("E_CONTRACT_UNKNOWN", `no contract "${name}"`, `use one of: ${CONTRACT_NAMES.join(", ")}`);
    }
    return name;
  };

  contract
    .command("describe")
    .argument("<name>", "contract name")
    .option("--json", "JSON envelope")
    .action((name: string) => act({ json, text: (d) => JSON.stringify(d.schema) }, () => ({ contract: name, schema: contractJsonSchema(known(name)) })));

  contract
    .command("validate")
    .argument("<name>", "contract name")
    .argument("<file>", "a .json file, or a .jsonl file checked row by row")
    .option("--json", "JSON envelope")
    .action((name: string, file: string) =>
      act({ json, text: (d) => (d.errors.length ? d.errors.join("\n") : `${file}: valid ${name} (${d.rows} row(s))`) }, () => {
        const c = known(name);
        if (!fs.existsSync(file)) throw new MfError("E_FILE_NOT_FOUND", `${file} does not exist`, "check the path");
        const text = fs.readFileSync(file, "utf-8");
        const rows = file.endsWith(".jsonl") ? text.split("\n").filter((l) => l.trim()) : [text];
        const errors: string[] = [];
        rows.forEach((row, i) => {
          const where = rows.length > 1 ? `${file}:${i + 1}` : file;
          let data: unknown;
          try {
            data = JSON.parse(row);
          } catch (err) {
            errors.push(`${where}: not JSON (${(err as Error).message})`);
            return;
          }
          const res = validateContract(c, data);
          if (!res.ok) errors.push(...res.errors.map((e) => `${where}: ${e}`));
        });
        const result = { contract: c, file, rows: rows.length, errors };
        if (errors.length) {
          throw withData(new MfError("E_CONTRACT_INVALID", `${errors.length} problem(s) in ${file}`, errors[0]!), result);
        }
        return result;
      })
    );

  const novelty = program.command("novelty").description("Novelty gate: check a scene's concept against the channel's concept register");

  novelty
    .command("check")
    .description("Fail (exit 3) when the scene's concept is a near copy of a recent video or its mechanism cluster is too big")
    .argument("<scene>", "scene.json with a `concept` field")
    .option("--channel <file>", "channel.json; its concept_register gives the register path")
    .option("--register <file>", "concepts.jsonl to use (instead of --channel)")
    .option("--json", "JSON envelope")
    .action((sceneFile: string, o: { channel?: string; register?: string }) => {
      const text = (d: NoveltyResult & { register: string }) => {
        const lines = [d.ok ? "PASS novelty gate" : "FAIL novelty gate", ...d.failures.map((f) => `  ${f}`)];
        if (d.suggestions.length) lines.push("suggestions:", ...d.suggestions.map((s) => `  ${s}`));
        lines.push(`closest of the last ${d.recent.length}:`, ...d.recent.slice(0, 3).map((m) => `  ${m.concept_id.padEnd(24)} differs on ${m.differ}; same: ${m.same.join(", ") || "-"}`));
        const c = d.cluster;
        lines.push(`cluster ${c.mechanism}: ${c.count} of ${c.window} (${Math.round(c.share * 100)}%, limit ${c.limit * 100}%${c.counted ? "" : ", not counted until 10 videos"})`);
        return lines.join("\n");
      };
      act({ json, text }, () => {
        if (!o.channel === !o.register) throw new MfError("E_USAGE", "give exactly one of --channel or --register", "for example --channel channels/kinetic-loops/channel.json");
        const regFile = o.register ?? registerFromChannel(o.channel!);
        const res = validateContract("scene", readJsonFile(sceneFile));
        if (!res.ok) throw new MfError("E_CONTRACT_INVALID", `${sceneFile}: ${res.errors[0]}`, "fix the scene (see `mf contract describe scene`)");
        const concept = (res.data as { concept?: Record<string, string> }).concept;
        if (!concept) throw new MfError("E_CONCEPT_MISSING", `${sceneFile} has no "concept"`, "add concept {mechanism, rule, outcome, look, sound, title_pattern}; tags: registry/concept-axes.json");
        const vocab = loadVocabulary();
        const result = { ...checkNovelty(concept as never, loadRegister(regFile, vocab), vocab), register: regFile };
        if (!result.ok) throw withData(new MfError("E_GATE_FAILED", result.failures[0]!, result.suggestions[0] ?? "change the concept"), result);
        return result;
      });
    });

  const qa = program.command("qa").description("Quality checks on a rendered video (advisory)");

  qa
    .command("check")
    .description("Check one MP4 (colour tags, timing, hook, safe zone, flashes, loudness, sound) and write qa.json; all checks are advisory")
    .argument("<video>", "MP4 file")
    .option("--out <file>", "where to write qa.json (default: <video name>.qa.json next to the video)")
    .option("--platforms <file>", "platforms.json; the safe box is the strictest safe_zone in it (default box x 120-960, y 270-1250 at 1080x1920)")
    .option("--run <id>", "run id to record in qa.json")
    .option("--no-cache", "analyse again even if the file was analysed before")
    .option("--json", "JSON envelope")
    .action((video: string, o: { out?: string; platforms?: string; run?: string; cache: boolean }) => {
      const text = (d: { out: string; seconds: number; report: QaReport }) => {
        const rows = d.report.checks.map((c) => `${c.result.toUpperCase().padEnd(5)} ${c.id.padEnd(18)} ${String(c.value).padEnd(10)} limit ${String(c.threshold).padEnd(10)}${c.hint ? `  ${c.hint}` : ""}`);
        const failed = d.report.checks.filter((c) => c.result === "fail").length;
        return [...rows, `${failed} advisory fail(s); nothing blocks (advisory only). Wrote ${d.out} (${d.seconds} s)`].join("\n");
      };
      act({ json, text }, async () => {
        const box = o.platforms ? safeBoxFromPlatforms(o.platforms) : DEFAULT_SAFE_BOX;
        const a = await analyze(video, box, { cache: o.cache });
        const report = buildReport(a, o.run ? { runId: o.run } : {});
        const res = validateContract("qa", report);
        if (!res.ok) throw new MfError("E_INTERNAL", `qa report does not match the qa contract: ${res.errors[0]}`, "this is a framework bug; report the command and the message");
        const out = o.out ?? path.join(path.dirname(video), `${path.basename(video, path.extname(video))}.qa.json`);
        fs.writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
        return { out, seconds: a.seconds, report };
      });
    });

  const run = program.command("run").description("Runs: start, resume, status (one folder per video in <studio>/runs/)");

  const stageTable = (st: RunState) =>
    st.stages.map((x) => `${x.name.padEnd(12)} ${x.status.padEnd(8)} attempts ${x.attempts}${x.error ? `  ${x.error.code}: ${x.error.hint}` : ""}`).join("\n");
  const runText = (d: RunResult) => `run ${d.id} (${d.dir})\nran: ${d.ran.join(", ") || "nothing (all up to date)"}\n${stageTable(d.state)}`;
  const runData = (r: RunResult) => ({ id: r.id, dir: r.dir, ran: r.ran, state: r.state });

  run
    .command("start")
    .description("Create a run from a scene.json and run its stages")
    .argument("<scene>", "scene.json (scene contract)")
    .option("--id <id>", "run id (default: the scene's id, else <date>_<type>_<seed>)")
    .option("--raw-only", "skip the HyperFrames finish (faster)")
    .option("--json", "JSON envelope")
    .action((scene: string, o: { id?: string; rawOnly?: boolean }) =>
      act({ json, text: runText }, async () =>
        runData(await startRun(scene, RUN_STAGES, { id: o.id, options: o.rawOnly ? { raw_only: true } : {}, command: "mf run start" }))
      )
    );

  run
    .command("resume")
    .description("Continue a run; stages with the same inputs and unchanged outputs are skipped")
    .argument("<id>", "run id")
    .option("--json", "JSON envelope")
    .action((id: string) => act({ json, text: runText }, async () => runData(await resumeRun(id, RUN_STAGES))));

  run
    .command("status")
    .description("Stage table of a run, plus audit gaps (should be none)")
    .argument("<id>", "run id")
    .option("--json", "JSON envelope")
    .action((id: string) =>
      act(
        { json, text: (d: { dir: string; state: RunState; audit_gaps: string[] }) => `${d.dir}\n${stageTable(d.state)}${d.audit_gaps.length ? `\naudit gaps: ${d.audit_gaps.join("; ")}` : ""}` },
        () => {
          const state = loadState(id);
          return { id, dir: runDir(id), state, audit_gaps: auditGaps(readAudit(id)) };
        }
      )
    );

  return program;
}

async function main(): Promise<void> {
  const program = buildProgram();
  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    if (err instanceof CommanderError) {
      // --help and --version are not errors.
      if (err.code === "commander.helpDisplayed" || err.code === "commander.version" || err.code === "commander.help") {
        process.exitCode = 0;
        return;
      }
      process.exitCode = emitError({ json }, new MfError("E_USAGE", err.message.replace(/^error: /, ""), "run `mf --help` or `mf <command> --help`"));
      return;
    }
    process.exitCode = emitError({ json }, err);
  }
}

main();
