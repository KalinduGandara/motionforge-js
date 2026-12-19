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
import { MfError, toErrorInfo } from "../core/errors.js";
import { registry } from "../scene/registry.js";
import { listScenes } from "../scenes/index.js";
import { describeSceneParams, hasParamSchema } from "../scenes/params.js";
import { auditGaps, loadState, readAudit, resumeRun, runDir, startRun, type RunResult, type RunState } from "../run/orchestrator.js";
import { RUN_STAGES } from "../run/stages.js";
import { makeRun, tableFor } from "../run/make.js";
import { checkNovelty, loadRegister, loadVocabulary, registerFromChannel, type NoveltyResult } from "../concept/novelty.js";
import { analyze, DEFAULT_SAFE_BOX } from "../qa/analyze.js";
import { buildReport, safeBoxFromPlatforms, type QaReport } from "../qa/checks.js";
import { firstError, hasPacks, makePacks, runLink, runReleaseTool, type ToolResult } from "../release/tool.js";
import { analyticsStatus, appendRead, channelDirOf, dueAt, loadReads, parsePaste, READ_DAYS, templateText, uploadIn, type ReadDay, type Status } from "../analytics/reads.js";
import type { ReadRow } from "../contracts/read.js";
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

  const release = program
    .command("release")
    .description("Release packs for manual upload: runs the Python release tool in place ($MF_RELEASE_TOOL) and writes <release>/<platform>/pack.json");

  const gate = (res: ToolResult, data: unknown) => {
    const e = firstError(res);
    if (e) throw withData(new MfError("E_GATE_FAILED", `${e.code}: ${e.message}`, e.hint || "see the issues in data"), data);
  };
  const issuesText = (res: ToolResult) => {
    const lines: string[] = [];
    for (const i of res.licence ?? []) lines.push(`licence   [${i.level}] ${i.code}: ${i.message}${i.hint ? ` (hint: ${i.hint})` : ""}`);
    for (const [p, r] of Object.entries(res.platforms ?? {})) {
      lines.push(`${p.padEnd(10)}${r.ok ? "ok" : "BLOCKED"}`);
      for (const i of r.issues) lines.push(`  [${i.level}] ${i.code}: ${i.message}${i.hint ? ` (hint: ${i.hint})` : ""}`);
    }
    return lines.join("\n");
  };
  const passThrough = (o: Record<string, unknown>, keys: string[]) =>
    keys.flatMap((k) => (o[k] === undefined || o[k] === false ? [] : o[k] === true ? [`--${k}`] : [`--${k}`, String(o[k])]));

  release
    .command("check")
    .description("Check a video + its post.json for every platform (limits, licence gate); exit 3 on an error")
    .argument("<video>", "the video; its <name>_post.json sits next to it")
    .option("--channel <dir>", "channel folder with channel.json (else $RELEASE_CHANNEL)")
    .option("--platforms <list>", "comma list: youtube,tiktok,instagram,facebook (default all)")
    .option("--json", "JSON envelope")
    .action((video: string, o: Record<string, unknown>) => {
      act({ json, text: issuesText }, () => {
        const res = runReleaseTool(["check", video, ...passThrough(o, ["channel", "platforms"])]);
        gate(res, res);
        return res;
      });
    });

  release
    .command("pack")
    .description("Build the release folder (UPLOAD.md, release.json) and one pack.json per platform; exit 3 when a platform is blocked")
    .argument("<video>", "the video; its <name>_post.json sits next to it")
    .option("--channel <dir>", "channel folder with channel.json (else $RELEASE_CHANNEL)")
    .option("--run <id>", "the mf run that made the video (fills run_id, framework_version, qa_ref)")
    .option("--concept <id>", "concept register id of the video")
    .option("--slot <time>", "upload time 'YYYY-MM-DD HH:MM' in --tz")
    .option("--tz <zone>", "audience time zone (default: channel.json)")
    .option("--platforms <list>", "comma list (default all)")
    .option("--out <dir>", "releases folder (default: the tool's)")
    .option("--force", "rebuild an existing release folder")
    .option("--json", "JSON envelope")
    .action((video: string, o: Record<string, unknown>) => {
      act({ json, text: (d: ToolResult & { packs: string[] }) => `${issuesText(d)}\nrelease folder: ${d.folder}\n${d.packs.join("\n")}` }, () => {
        const link = runLink(o.run as string | undefined, o.concept as string | undefined);
        const res = runReleaseTool(["pack", video, ...passThrough(o, ["channel", "slot", "tz", "platforms", "out", "force"])]);
        if (!res.folder) throw new MfError("E_TOOL_FAILED", "the release tool did not name the release folder", "run `release pack` by hand to see what happened");
        const { files } = makePacks(res.folder, link, { channelDir: (o.channel as string | undefined) ?? process.env.RELEASE_CHANNEL, keep: false });
        const data = { ...res, packs: files };
        gate(res, data);
        return data;
      });
    });

  release
    .command("done")
    .description("Record an upload (video id, time) and update that release's pack.json files")
    .argument("<folder>", "release folder path, or its name under --out")
    .requiredOption("--platform <name>", "youtube, tiktok, instagram or facebook")
    .option("--url <url>", "link to the live post")
    .option("--video-id <id>", "platform video id (YouTube: read from --url when not given)")
    .option("--out <dir>", "releases folder (default: the tool's)")
    .option("--channel <dir>", "channel folder (made_for_kids, if the packs do not have it yet)")
    .option("--json", "JSON envelope")
    .action((folder: string, o: Record<string, unknown>) => {
      act({ json, text: (d: ToolResult) => `${d.platform} done${d.video_id ? ` (video id ${d.video_id})` : ""}; pending: ${d.pending?.join(", ") || "none"}` }, () => {
        const res = runReleaseTool(["done", folder, ...passThrough({ ...o, "video-id": o.videoId }, ["platform", "url", "video-id", "out"])]);
        const { files } = makePacks(res.folder!, null, { channelDir: (o.channel as string | undefined) ?? process.env.RELEASE_CHANNEL, keep: true });
        return { ...res, packs: files };
      });
    });

  release
    .command("import")
    .description("One-time import: make pack.json files from old release.json files (folders that already have packs are skipped)")
    .argument("<folders...>", "release folders that hold a release.json")
    .option("--channel <dir>", "channel folder (made_for_kids when release.json has no YouTube block)")
    .option("--json", "JSON envelope")
    .action((folders: string[], o: { channel?: string }) => {
      type Result = { imported: string[]; skipped: string[]; failed: { folder: string; code: string; message: string }[] };
      const text = (d: Result) =>
        [...d.imported.map((f) => `imported ${f}`), ...d.skipped.map((f) => `skipped ${f} (packs exist)`), ...d.failed.map((x) => `FAILED ${x.folder}: ${x.code}: ${x.message}`)].join("\n");
      act({ json, text }, () => {
        const out: Result = { imported: [], skipped: [], failed: [] };
        for (const f of folders) {
          try {
            if (hasPacks(f)) {
              out.skipped.push(f);
              continue;
            }
            // "release.json" is relative to the release folder: no machine path in the pack
            makePacks(f, null, { channelDir: o.channel, importedFrom: "release.json", keep: true });
            out.imported.push(f);
          } catch (err) {
            const info = toErrorInfo(err);
            out.failed.push({ folder: f, code: info.code, message: info.message });
          }
        }
        if (out.failed.length) throw withData(new MfError("E_TOOL_FAILED", `${out.failed.length} of ${folders.length} folder(s) failed to import`, "see data.failed; fix those folders and run import again"), out);
        return out;
      });
    });

  const analytics = program.command("analytics").description("Day-3 / day-7 reads of uploaded Shorts (YouTube): template, paste, status");

  /** Channel folder: --channel, else the folder with channel.json above `from`, else $RELEASE_CHANNEL. */
  const channelFor = (opt: string | undefined, from: string) => {
    const dir = opt ?? channelDirOf(from) ?? process.env.RELEASE_CHANNEL;
    if (!dir || !fs.existsSync(path.join(dir, "channel.json"))) {
      throw new MfError("E_USAGE", `no channel folder found (${dir ?? "none above " + from})`, "pass --channel channels/<channel> (the folder with channel.json)");
    }
    return path.resolve(dir);
  };

  analytics
    .command("template")
    .description("Write the fill-in file for one read of an uploaded Short (into <channel>/analytics/paste/)")
    .argument("<release>", "release folder (holds release.json and youtube/pack.json)")
    .option("--day <n>", "3 or 7 (default: the first read not yet stored)")
    .option("--channel <dir>", "channel folder (default: found above the release folder)")
    .option("--force", "overwrite an existing fill-in file")
    .option("--json", "JSON envelope")
    .action((folder: string, o: { day?: string; channel?: string; force?: boolean }) => {
      act({ json, text: (d: { file: string; due_from: string; kept: boolean }) => `${d.kept ? "kept (already there; --force to overwrite)" : "wrote"} ${d.file}\ndue from ${d.due_from}` }, () => {
        const ch = channelFor(o.channel, folder);
        const u = uploadIn(folder, ch);
        let day: ReadDay;
        if (o.day !== undefined) {
          if (o.day !== "3" && o.day !== "7") throw new MfError("E_USAGE", `--day ${o.day}`, "use --day 3 or --day 7");
          day = Number(o.day) as ReadDay;
        } else {
          const stored = new Set(loadReads(ch).filter((r) => r.video_id === u.video_id).map((r) => r.day));
          const next = READ_DAYS.find((d) => !stored.has(d));
          if (next === undefined) throw new MfError("E_READ_EXISTS", `both reads of ${u.video_id ?? u.release} are stored`, "pass --day 3 or --day 7 to make a file for a re-read");
          day = next;
        }
        const text = templateText(u, day);
        const file = path.join(ch, "analytics", "paste", `${u.video_id}-day${day}.txt`);
        const kept = fs.existsSync(file) && !o.force;
        if (!kept) {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, text);
        }
        return { file, day, video_id: u.video_id, due_from: dueAt(u.uploaded_at!, day).toISOString(), kept };
      });
    });

  analytics
    .command("paste")
    .description("Check a filled file and add its read to <channel>/analytics/reads.jsonl (read contract)")
    .argument("<file>", "the filled file from mf analytics template")
    .option("--channel <dir>", "channel folder (default: found above the file)")
    .option("--force", "store a read taken before its day (E_READ_EARLY), or replace a stored read (E_READ_EXISTS; the new row wins)")
    .option("--json", "JSON envelope")
    .action((file: string, o: { channel?: string; force?: boolean }) => {
      act({ json, text: (r: ReadRow) => `stored day-${r.day} read of ${r.video_id} (${r.age_h} h after upload): ${r.views ?? "-"} views, ${r.avg_view_pct ?? "-"}% viewed` }, () => {
        if (!fs.existsSync(file)) throw new MfError("E_FILE_NOT_FOUND", `${file} does not exist`, "make it with mf analytics template <release>");
        const ch = channelFor(o.channel, path.dirname(file));
        const row = parsePaste(fs.readFileSync(file, "utf-8"), ch);
        appendRead(ch, row, o.force);
        return row;
      });
    });

  analytics
    .command("status")
    .description("Uploads and their day-3 / day-7 reads; lists every gap (missing read, upload with no video id)")
    .option("--channel <dir>", "channel folder (default: found above the current folder, else $RELEASE_CHANNEL)")
    .option("--json", "JSON envelope")
    .action((o: { channel?: string }) => {
      const text = (d: Status) =>
        [
          ...d.uploads.map((u) => `${u.release}  ${u.video_id ?? `no video id yet (planned ${u.planned ?? "-"})`}  ${Object.entries(u.reads).map(([k, r]) => `${k} ${r.state}${r.late ? " (late)" : ""}`).join(", ")}`),
          d.gaps.length ? `gaps:\n  ${d.gaps.join("\n  ")}` : "gaps: none",
        ].join("\n");
      act({ json, text }, () => analyticsStatus(channelFor(o.channel, process.cwd())));
    });

  const run = program.command("run").description("Runs: make, start, resume, status (one folder per video in <studio>/runs/)");

  const stageTable = (st: RunState) =>
    st.stages.map((x) => `${x.name.padEnd(12)} ${x.status.padEnd(8)} attempts ${x.attempts}${x.error ? `  ${x.error.code}: ${x.error.hint}` : ""}`).join("\n");
  /** Release folder of a run whose pack stage is done (from stages/pack/pack.json). */
  const releaseFolder = (r: RunResult): string | null => {
    const f = path.join(r.dir, "stages", "pack", "pack.json");
    return fs.existsSync(f) ? ((JSON.parse(fs.readFileSync(f, "utf-8")) as { folder?: string }).folder ?? null) : null;
  };
  type RunOut = ReturnType<typeof runData>;
  const runText = (d: RunOut) => {
    const lines = [`run ${d.id} (${d.dir})`, `ran: ${d.ran.join(", ") || "nothing (all up to date)"}`, stageTable(d.state)];
    if (d.paused) {
      lines.push(
        "",
        `PAUSED after ${d.paused.after}: check the brief before the render.`,
        `  read  ${path.join(d.dir, "stages", "brief", "brief.md")}`,
        `  edit  ${path.join(d.dir, "scene.json")} (optional)`,
        `  then  mf run resume ${d.id}`
      );
    }
    if (d.release_folder) lines.push("", `release folder: ${d.release_folder}`, `post text: ${path.join(d.dir, "post.json")} (edit it and resume to rebuild the pack)`);
    return lines.join("\n");
  };
  const runData = (r: RunResult) => ({ id: r.id, dir: r.dir, ran: r.ran, state: r.state, paused: r.paused ?? null, release_folder: releaseFolder(r) });

  run
    .command("make")
    .description("Make one Short from a scene type and an idea: brief call, novelty gate, pause for your check, then (after resume) seed search, render, qa, release-text call, release pack")
    .argument("<type>", "scene type (see `mf scene list`)")
    .option("--idea <text>", "what the Short is about")
    .option("--channel <dir>", "channel folder with channel.json (else $RELEASE_CHANNEL)")
    .option("--id <id>", "run id (default <date>_<type>)")
    .option("--slot <time>", "upload time 'YYYY-MM-DD HH:MM' in the channel's audience time zone")
    .option("--raw-only", "skip the HyperFrames finish (faster)")
    .option("--json", "JSON envelope")
    .action((type: string, o: { idea?: string; channel?: string; id?: string; slot?: string; rawOnly?: boolean }) =>
      act({ json, text: runText }, async () => {
        const channel = o.channel ?? process.env.RELEASE_CHANNEL;
        if (!channel) throw new MfError("E_USAGE", "no channel folder", "pass --channel <dir> (or set RELEASE_CHANNEL)");
        return runData(await makeRun(type, o.idea ?? "", { channel, id: o.id, slot: o.slot, rawOnly: o.rawOnly }));
      })
    );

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
    .description("Continue a run; stages with the same inputs and unchanged outputs are skipped. For a make run this also approves the brief")
    .argument("<id>", "run id")
    .option("--json", "JSON envelope")
    .action((id: string) => act({ json, text: runText }, async () => runData(await resumeRun(id, tableFor(id)))));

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
