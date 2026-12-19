/**
 * `mf run make` (AGE-6): one Short from a scene type and an idea line, to a release pack.
 * Stages: brief (sonnet call) -> novelty -> [pause for the brief check] -> seed_search ->
 * render -> qa (advisory) -> release_text (haiku call) -> pack (release tool).
 */
import fs from "node:fs";
import path from "node:path";

import { MfError } from "../core/errors.js";
import { registry } from "../scene/registry.js";
import "../scenes/index.js";
import { briefStage, releaseTextStage } from "./agent-stages.js";
import { beginRun, runDir, type RunOptions, type RunResult, type RunState, type StageDef } from "./orchestrator.js";
import { noveltyStage, packStage, qaStage, renderStage, RUN_STAGES, seedSearchStage } from "./stages.js";

export const MAKE_STAGES: StageDef[] = [briefStage, noveltyStage, seedSearchStage, renderStage, qaStage, releaseTextStage, packStage];

/** The stage table of an existing run: make runs (options.make) use MAKE_STAGES. */
export function tableFor(id: string): StageDef[] {
  const file = path.join(runDir(id), "options.json");
  if (!fs.existsSync(file)) return RUN_STAGES;
  try {
    return (JSON.parse(fs.readFileSync(file, "utf-8")) as RunOptions).make ? MAKE_STAGES : RUN_STAGES;
  } catch {
    return RUN_STAGES; // the orchestrator reports the broken file with its own code
  }
}

/** The release folder of a run, only when its pack stage is done (an earlier pack.json can outlive a failed pack). */
export function releaseFolderOf(dir: string, state: RunState): string | null {
  if (state.stages.find((s) => s.name === "pack")?.status !== "done") return null;
  try {
    return (JSON.parse(fs.readFileSync(path.join(dir, "stages", "pack", "pack.json"), "utf-8")) as { folder?: string }).folder ?? null;
  } catch {
    return null;
  }
}

const SLOT_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;

/** All input checks happen before the run folder exists, so a bad call leaves nothing behind. */
export async function makeRun(
  type: string,
  idea: string,
  opts: { channel: string; id?: string; slot?: string; rawOnly?: boolean; command?: string }
): Promise<RunResult> {
  if (!registry.get("scene", type)) throw new MfError("E_SCENE_UNKNOWN", `no scene "${type}"`, "see `mf scene list` for the ids");
  if (!idea.trim()) throw new MfError("E_USAGE", "--idea is empty", 'say what the Short is about, for example --idea "10 gates in 8 seconds"');
  const channel = path.resolve(opts.channel);
  if (!fs.existsSync(path.join(channel, "channel.json"))) {
    throw new MfError("E_FILE_NOT_FOUND", `${path.join(channel, "channel.json")} does not exist`, "pass the channel folder (the one with channel.json) as --channel");
  }
  if (opts.slot !== undefined && !SLOT_RE.test(opts.slot)) throw new MfError("E_USAGE", `bad --slot "${opts.slot}"`, "use 'YYYY-MM-DD HH:MM' in the channel's audience time zone");
  const local = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const id = opts.id ?? `${local}_${type}`;
  const make = { type, idea: idea.trim(), channel, ...(opts.slot ? { slot: opts.slot } : {}) };
  return beginRun(id, MAKE_STAGES, { options: { ...(opts.rawOnly ? { raw_only: true } : {}), make }, command: opts.command ?? "mf run make" });
}
