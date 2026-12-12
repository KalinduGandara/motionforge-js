import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";

import { RenderConfigSchema } from "./core/config.js";
import { findBestSeed, type SimulationFinderResult } from "./core/finder.js";
import { buildMetricsFile } from "./core/metrics-file.js";
import { ScoreConfigError, loadScoreConfig } from "./core/pacing.js";
import { buildAndRenderHyperFrames, type EditorialChapterInput } from "./editorial/hyperframes-builder.js";
import { masterFinalMp4 } from "./audio/mastering.js";
import { getFrameworkVersion } from "./core/framework-version.js";
import { exportSimulation } from "./render/exporter.js";
import { createScene, listScenes } from "./scenes/index.js";
import {
  SceneParamError,
  loadSceneSpecFile,
  parseSetArgs,
  resolveSceneParams,
  type SceneSpecFile,
} from "./scenes/params.js";
import { CONTRACT_NAMES, contractJsonSchema, isContractName, validateContract } from "./contracts/index.js";

const program = new Command();

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

/**
 * Scene id + checked params from the argument, --spec and --set (SCE-1).
 * --set wins over the spec's params; an argument must match the spec's scene.
 */
function resolveSceneInput(
  argId: string | undefined,
  opts: { set: string[]; spec?: string }
): { sceneId: string; params: Record<string, unknown>; spec?: SceneSpecFile } {
  const spec = opts.spec ? loadSceneSpecFile(opts.spec) : undefined;
  if (argId && spec && argId !== spec.scene) {
    throw new SceneParamError(
      "E_SPEC_INVALID",
      `scene '${argId}' does not match the spec's scene '${spec.scene}'`,
      "leave out the scene argument when you pass --spec"
    );
  }
  const sceneId = argId ?? spec?.scene;
  if (!sceneId) {
    throw new SceneParamError("E_SPEC_INVALID", "no scene given", "pass a scene id or --spec <file>");
  }
  const params = resolveSceneParams(sceneId, { ...(spec?.params ?? {}), ...parseSetArgs(opts.set) });
  return { sceneId, params, spec };
}

/** Top seeds as a small table (the agent reads this, not the full report). */
function searchTable(res: SimulationFinderResult, top = 5): string {
  const f = (v: number | null) => (v === null ? "-" : v.toFixed(2));
  const rows = res.trials.slice(0, top).map((t) => {
    const c = t.checks;
    const ok = [c.firstEvent ? "" : "first", c.quiet ? "" : "quiet", c.payoff ? "" : "payoff"].filter(Boolean);
    return `${String(t.seed).padStart(6)} ${t.score.toFixed(1).padStart(7)} ${t.durationSec.toFixed(1).padStart(6)} ` +
      `${f(t.pacing.firstEventSec).padStart(6)} ${f(t.pacing.longestQuietSec).padStart(6)} ` +
      `${t.pacing.eventsPerSec.toFixed(1).padStart(5)} ${(t.completed ? "yes" : "no").padStart(4)}  ${ok.length ? "FAIL " + ok.join(",") : "ok"}`;
  });
  return ["  seed   score    dur  first  quiet  ev/s done  Q-13", ...rows].join("\n");
}

/** Full search report (SIM-1): every trial with its pacing numbers and score parts. */
function writeSearchReport(
  file: string,
  info: { sceneId: string; params: Record<string, unknown>; startSeed: number; candidates: number; targetMinSec: number; targetMaxSec: number },
  res: SimulationFinderResult
): void {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const report = {
    report: "seed-search",
    version: "0.1.0",
    scene: info.sceneId,
    params: info.params,
    start_seed: info.startSeed,
    candidates: info.candidates,
    tried: res.trials.length,
    target_s: [info.targetMinSec, info.targetMaxSec],
    score_config: res.scoreConfig,
    best_seed: res.best.seed,
    trials: res.trials,
  };
  fs.writeFileSync(file, JSON.stringify(report, null, 2) + "\n", "utf-8");
}

/** A CLI value the user typed wins; else the spec's value; else the option default. */
function pick<T>(cmd: Command, key: string, cliValue: T, specValue: T | undefined): T {
  return cmd.getOptionValueSource(key) === "cli" || specValue === undefined ? cliValue : specValue;
}

program
  .name("mfjs")
  .description("MotionForge-JS — Skia + Rapier2D + Studio WebAudio + HyperFrames Video Engine")
  .version("1.0.0");

program
  .command("list")
  .description("List all available MotionForge-JS scenes")
  .action(() => {
    console.log(JSON.stringify(listScenes(), null, 2));
  });

program
  .command("find")
  .description("Run SimulationFinder to pick the optimal seed for true arena fullness")
  .argument("[sceneId]", "Scene identifier (or use --spec)")
  .option("--set <key=value>", "Scene param, repeatable (see errors for valid keys)", collect, [])
  .option("--spec <file>", "Scene spec JSON (specs/*.json); its params, then --set on top")
  .option("-s, --seed <number>", "Starting seed", "42")
  .option("-c, --candidates <number>", "Candidate seeds to test", "30")
  .option("-d, --duration <number>", "Max duration seconds", "30")
  .option("--score <file>", "Score weights JSON (partial; see core/pacing.ts); bad keys fail")
  .option("--report <file>", "Where to write the full search report", "output/search.json")
  .action(async (argId: string | undefined, opts: { seed: string; candidates: string; duration: string; set: string[]; spec?: string; score?: string; report: string }) => {
    const { sceneId, params } = resolveSceneInput(argId, opts);
    const sample = createScene(sceneId, params);
    const cfg = RenderConfigSchema.parse({
      seed: Number(opts.seed),
      maxDurationSec: Number(opts.duration),
      audio: sample.defaultAudio ?? {},
      sceneParams: params,
    });
    const score = opts.score ? loadScoreConfig(opts.score) : undefined;
    const res = await findBestSeed(() => createScene(sceneId, params), cfg, {
      candidateCount: Number(opts.candidates),
      targetMinSec: 18,
      targetMaxSec: 28,
      score,
      stopEarly: false,
    });
    writeSearchReport(
      opts.report,
      { sceneId, params, startSeed: Number(opts.seed), candidates: Number(opts.candidates), targetMinSec: 18, targetMaxSec: 28 },
      res
    );
    console.log(`${sceneId}: best seed ${res.best.seed} of ${res.trials.length} tried\n${searchTable(res)}\nreport: ${opts.report}`);
  });

program
  .command("render")
  .description("Render a single scene (Skia MSAA + Studio -14 LUFS audio + optional HyperFrames polish)")
  .argument("[sceneId]", "Scene identifier (or use --spec)")
  .option("--set <key=value>", "Scene param, repeatable, e.g. --set rings=10 (see errors for valid keys)", collect, [])
  .option("--spec <file>", "Scene spec JSON (specs/*.json): scene, aspect, seed, durationSec, params")
  .option("-a, --aspect <aspect>", "Target aspect: 9:16 | 16:9", "9:16")
  .option("-s, --seed <number>", "Deterministic seed (omit to auto-find)")
  .option("-f, --fps <number>", "Frame rate", "60")
  .option("-d, --duration <number>", "Max duration seconds", "30")
  .option("--raw-only", "Skip HyperFrames editorial polish", false)
  .option("--quality <q>", "HyperFrames quality: draft | looks | final", "looks")
  .option("--supersample <n>", "Render at n x size, then downscale (1-2)", "1")
  .option("--candidates <n>", "Seeds to try when no seed is given", "30")
  .option("--score <file>", "Score weights JSON for the seed search")
  .option("--outro", "Add the branded outro (default: on for 16:9, off for 9:16 Shorts)")
  .option("--no-outro", "Leave out the branded outro")
  .option("-o, --output <path>", "Output MP4 path", "output/scene.mp4")
  .action(
    async (
      argId: string | undefined,
      opts: {
        set: string[];
        spec?: string;
        aspect: "9:16" | "16:9";
        seed?: string;
        fps: string;
        duration: string;
        rawOnly: boolean;
        quality: "draft" | "looks" | "final";
        supersample: string;
        candidates: string;
        score?: string;
        outro?: boolean;
        output: string;
      },
      cmd: Command
    ) => {
      const { sceneId, params, spec } = resolveSceneInput(argId, opts);
      opts.aspect = pick(cmd, "aspect", opts.aspect, spec?.aspect);
      opts.duration = pick(cmd, "duration", opts.duration, spec?.durationSec?.toString());
      opts.seed = pick(cmd, "seed", opts.seed, spec?.seed?.toString());
      const sample = createScene(sceneId, params);
      const isPortrait = opts.aspect === "9:16";
      const width = isPortrait ? 1080 : 1920;
      const height = isPortrait ? 1920 : 1080;

      let seed = opts.seed ? Number(opts.seed) : 42;
      if (!opts.seed) {
        const probeCfg = RenderConfigSchema.parse({
          width,
          height,
          fps: Number(opts.fps),
          maxDurationSec: Number(opts.duration),
          seed,
          audio: sample.defaultAudio ?? {},
          sceneParams: params,
        });
        const found = await findBestSeed(() => createScene(sceneId, params), probeCfg, {
          candidateCount: Number(opts.candidates),
          targetMinSec: 17,
          targetMaxSec: 28,
          score: opts.score ? loadScoreConfig(opts.score) : undefined,
          stopEarly: false,
        });
        seed = found.best.seed;
        const reportPath = path.resolve(opts.output).replace(/\.mp4$/i, ".search.json");
        writeSearchReport(
          reportPath,
          { sceneId, params, startSeed: 42, candidates: Number(opts.candidates), targetMinSec: 17, targetMaxSec: 28 },
          found
        );
        console.error(`[render:${sceneId}] seed search: best ${seed} of ${found.trials.length}\n${searchTable(found)}`);
      }

      const cfg = RenderConfigSchema.parse({
        width,
        height,
        fps: Number(opts.fps),
        maxDurationSec: Number(opts.duration),
        seed,
        supersample: Number(opts.supersample),
        audio: sample.defaultAudio ?? {},
        sceneParams: params,
      });

      const outAbs = path.resolve(opts.output);
      const directExport = opts.rawOnly || (isPortrait && sample.loopPeriodSec !== undefined);
      const rawMp4 = directExport ? outAbs : outAbs.replace(/\.mp4$/i, ".raw.mp4");
      const scene = createScene(sceneId, params);
      const exp = await exportSimulation(scene, cfg, rawMp4, {
        onProgress: (t, est, fill) => {
          console.error(`[render:${sceneId}] t=${t.toFixed(1)}s / ${est}s | fill=${Math.round(fill * 100)}%`);
        },
      });
      // Pacing numbers of the rendered run (SIM-1; P-1 metrics contract).
      const metricsPath = exp.telemetryPath.replace(/\.telemetry\.json$/i, ".metrics.json");
      fs.writeFileSync(metricsPath, JSON.stringify(buildMetricsFile(exp.telemetry, cfg.postClimaxHoldSec), null, 2) + "\n", "utf-8");

      if (directExport) {
        // The raw file is the delivered file here: give it the final loudness pass (ASM-1).
        const finalLoudness = cfg.audio.enabled ? masterFinalMp4(outAbs) : null;
        console.log(JSON.stringify({ mode: "raw", ...exp, finalLoudness }, null, 2));
        return;
      }

      const hfDir = path.join(path.dirname(outAbs), `hf_${sceneId}_${opts.aspect.replace(":", "x")}`);
      const hfRes = buildAndRenderHyperFrames({
        compositionDir: hfDir,
        outputVideoPath: outAbs,
        aspect: opts.aspect,
        fps: Number(opts.fps),
        quality: opts.quality,
        // No outro on Shorts: an end card hurts Shorts retention (decision 25).
        outroSec: (opts.outro ?? !isPortrait) ? undefined : 0,
        chapters: [
          {
            id: sceneId,
            title: sample.title,
            hook: sample.defaultHook,
            videoPath: exp.videoPath,
            wavPath: exp.wavPath,
            telemetry: exp.telemetry,
          },
        ],
      });

      // HyperFrames re-mixes and re-encodes the audio: master loudness on its output (ASM-1).
      const finalLoudness = masterFinalMp4(hfRes.outputVideoPath);

      console.log(
        JSON.stringify(
          {
            mode: "hyperframes",
            outputVideoPath: hfRes.outputVideoPath,
            totalDurationSec: hfRes.totalDurationSec,
            finalLoudness,
            telemetryPath: exp.telemetryPath,
            telemetrySummary: {
              seed: exp.telemetry.seed,
              peakFillRatio: exp.telemetry.peakFillRatio,
              peakCount: exp.telemetry.peakCount,
              trimEndSec: exp.telemetry.trimEndSec,
            },
          },
          null,
          2
        )
      );
    }
  );

program
  .command("compile")
  .description("Render multiple scenes and assemble a Luminous Kinetic Atelier HyperFrames compilation")
  .option("--scenes <list>", "Comma-separated scene IDs", "katana-slicer,coffee-caustic,hydraulic-press,ellipse-focus,cell-split,pi-blocks")
  .option("-a, --aspect <aspect>", "Target aspect: 16:9 | 9:16", "16:9")
  .option("-f, --fps <number>", "Frame rate", "60")
  .option("--quality <q>", "HyperFrames quality: draft | looks | final", "looks")
  .option("--target-min <n>", "Finder target min chapter seconds", "17")
  .option("--target-max <n>", "Finder target max chapter seconds", "28")
  .option("--max-duration <n>", "Max chapter simulation seconds", "30")
  .option("--reuse", "Reuse already-rendered chapter clips in work_chapters", false)
  .option("-o, --output <path>", "Output compilation MP4 path", "output/compilation.mp4")
  .action(
    async (opts: {
      scenes: string;
      aspect: "16:9" | "9:16";
      fps: string;
      quality: "draft" | "looks" | "final";
      targetMin: string;
      targetMax: string;
      maxDuration: string;
      reuse: boolean;
      output: string;
    }) => {
      const ids = opts.scenes
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const outAbs = path.resolve(opts.output);
      const workDir = path.join(path.dirname(outAbs), "work_chapters");
      fs.mkdirSync(workDir, { recursive: true });

      const isPortrait = opts.aspect === "9:16";
      const width = isPortrait ? 1080 : 1920;
      const height = isPortrait ? 1920 : 1080;
      const fps = Number(opts.fps);

      const chapters: EditorialChapterInput[] = [];
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i]!;
        const meta = createScene(id);
        const clipMp4 = path.join(workDir, `${String(i + 1).padStart(2, "0")}_${id}.mp4`);
        const clipTelemetry = clipMp4.replace(/\.mp4$/i, ".telemetry.json");
        const clipWav = clipMp4.replace(/\.mp4$/i, ".master.wav");
        if (opts.reuse && fs.existsSync(clipMp4) && fs.existsSync(clipTelemetry) && fs.existsSync(clipWav)) {
          console.error(`[compile] reuse ${id}`);
          chapters.push({
            id,
            title: meta.title,
            hook: meta.defaultHook,
            videoPath: clipMp4,
            wavPath: clipWav,
            telemetry: JSON.parse(fs.readFileSync(clipTelemetry, "utf-8")),
          });
          continue;
        }
        const maxDur = Number(opts.maxDuration);
        const tMin = Number(opts.targetMin);
        const tMax = Number(opts.targetMax);
        const probeCfg = RenderConfigSchema.parse({
          width,
          height,
          fps,
          maxDurationSec: maxDur,
          seed: 42 + i,
          audio: meta.defaultAudio ?? {},
        });
        let found = await findBestSeed(() => createScene(id), probeCfg, {
          candidateCount: 4,
          targetMinSec: tMin,
          targetMaxSec: tMax,
        });
        if (!found.best.completed) {
          found = await findBestSeed(() => createScene(id), probeCfg, {
            candidateCount: 12,
            targetMinSec: tMin,
            targetMaxSec: tMax,
          });
        }
        if (!found.best.completed) {
          throw new Error(`Scene ${id} never completes within max duration`);
        }
        console.error(`[compile] ${id}: seed=${found.best.seed} duration=${found.best.durationSec}s`);

        const cfg = RenderConfigSchema.parse({
          width,
          height,
          fps,
          maxDurationSec: maxDur,
          seed: found.best.seed,
          audio: meta.defaultAudio ?? {},
        });
        const scene = createScene(id);
        const exp = await exportSimulation(scene, cfg, clipMp4);
        chapters.push({
          id,
          title: meta.title,
          hook: meta.defaultHook,
          videoPath: exp.videoPath,
          wavPath: exp.wavPath,
          telemetry: exp.telemetry,
        });
      }

      const hfDir = path.join(path.dirname(outAbs), "hf_compilation");
      const hfRes = buildAndRenderHyperFrames({
        compositionDir: hfDir,
        outputVideoPath: outAbs,
        chapters,
        aspect: opts.aspect,
        fps,
        transitionSec: 0.3,
        audioCrossfadeSec: 0.15,
        quality: opts.quality,
      });

      const manifestPath = outAbs.replace(/\.mp4$/i, ".compilation.json");
      fs.writeFileSync(
        manifestPath,
        JSON.stringify(
          {
            framework: getFrameworkVersion(),
            outputVideoPath: hfRes.outputVideoPath,
            totalDurationSec: hfRes.totalDurationSec,
            chapters: hfRes.chapterTimestamps,
            telemetrySummary: chapters.map((c) => ({
              id: c.id,
              title: c.title,
              seed: c.telemetry.seed,
              durationSec: c.telemetry.actualDurationSec,
              peakFillRatio: c.telemetry.peakFillRatio,
              peakCount: c.telemetry.peakCount,
              heroBeforeTimeSec: c.telemetry.heroBeforeTimeSec,
              heroAfterTimeSec: c.telemetry.heroAfterTimeSec,
            })),
          },
          null,
          2
        ) + "\n",
        "utf-8"
      );

      const finalLoudness = masterFinalMp4(hfRes.outputVideoPath);

      console.log(
        JSON.stringify(
          {
            outputVideoPath: hfRes.outputVideoPath,
            finalLoudness,
            manifestPath,
            totalDurationSec: hfRes.totalDurationSec,
            chapterTimestamps: hfRes.chapterTimestamps,
          },
          null,
          2
        )
      );
    }
  );

program
  .command("describe")
  .description(`Print a contract's JSON Schema (${CONTRACT_NAMES.join(", ")})`)
  .argument("<contract>", "Contract name")
  .option("--validate <file>", "Check a JSON file (or a .jsonl file, row by row) against the contract")
  .action((name: string, opts: { validate?: string }) => {
    if (!isContractName(name)) {
      console.error(`unknown contract "${name}"; known: ${CONTRACT_NAMES.join(", ")}`);
      process.exit(2);
    }
    if (!opts.validate) {
      console.log(JSON.stringify(contractJsonSchema(name)));
      return;
    }
    const text = fs.readFileSync(opts.validate, "utf-8");
    const rows = opts.validate.endsWith(".jsonl")
      ? text.split("\n").filter((l) => l.trim())
      : [text];
    let bad = 0;
    rows.forEach((row, i) => {
      const where = rows.length > 1 ? `${opts.validate}:${i + 1}` : opts.validate!;
      let data: unknown;
      try {
        data = JSON.parse(row);
      } catch (err) {
        console.error(`${where}: not JSON (${(err as Error).message})`);
        bad++;
        return;
      }
      const res = validateContract(name, data);
      if (!res.ok) {
        bad++;
        for (const e of res.errors) console.error(`${where}: ${e}`);
      }
    });
    if (bad) process.exit(2);
    console.log(`${opts.validate}: valid ${name}`);
  });

program.parseAsync(process.argv).catch((err) => {
  if (err instanceof SceneParamError || err instanceof ScoreConfigError) {
    console.error(`error ${err.code}: ${err.message}\nhint: ${err.hint}`);
    process.exit(2);
  }
  console.error(err);
  process.exit(1);
});
