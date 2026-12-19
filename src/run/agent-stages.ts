/**
 * Stages of `mf run make` that make a model call (AGE-6). Each goes through callAgent()
 * (budget, usage row, schema check) and is an agentStage: a code change does not repeat the
 * call; a new PROMPT_VERSION or model does. The agent gets no tools, so the few facts it needs
 * are written into the prompt (design D6).
 *   brief  sonnet: brief text + scene params + concept axes -> brief.md, scene.json
 */
import fs from "node:fs";
import path from "node:path";
import { z as z3 } from "zod";
import { z } from "zod/v4";

import { callAgent } from "../agent/call.js";
import { validateContract } from "../contracts/index.js";
import { AXES } from "../contracts/concept.js";
import { loadRegister, loadVocabulary, newestFirst, RECENT_WINDOW, MIN_DIFF_AXES, registerFromChannel, type Vocabulary } from "../concept/novelty.js";
import { MfError } from "../core/errors.js";
import { registry } from "../scene/registry.js";
import "../scenes/index.js";
import { describeSceneParams, hasParamSchema, SCENE_PARAM_SCHEMAS } from "../scenes/params.js";
import type { MakeInputs, PreSceneStageDef } from "./orchestrator.js";

export const BRIEF_PROMPT_VERSION = 1;
export const BRIEF_MODEL = "sonnet";

/** The channel look every new scene uses (one theme today; REN-6 adds more). */
export const DEFAULT_THEME = "kinetic-atelier";

// ---------------------------------------------------------------- answer schemas

/**
 * zod v4 schema of the params an agent may set for a scene type, made from the SCE-1 param
 * schema (zod v3): same keys, types and ranges; every key optional (missing = live default).
 */
export function paramAnswerSchema(type: string): z.ZodType<Record<string, unknown>> {
  if (!hasParamSchema(type)) return z.strictObject({});
  const shape = SCENE_PARAM_SCHEMAS[type].shape as Record<string, z3.ZodTypeAny>;
  const fields: Record<string, z.ZodOptional<z.ZodType>> = {};
  for (const [key, field] of Object.entries(shape)) {
    const inner = field instanceof z3.ZodDefault ? (field._def.innerType as z3.ZodTypeAny) : field;
    let v: z.ZodType;
    if (inner instanceof z3.ZodNumber) {
      let n = z.number();
      for (const c of inner._def.checks) {
        if (c.kind === "int") n = n.int();
        else if (c.kind === "min") n = c.inclusive ? n.min(c.value) : n.gt(c.value);
        else if (c.kind === "max") n = c.inclusive ? n.max(c.value) : n.lt(c.value);
      }
      v = n;
    } else if (inner instanceof z3.ZodEnum) {
      v = z.enum(inner._def.values as [string, ...string[]]);
    } else if (inner instanceof z3.ZodBoolean) {
      v = z.boolean();
    } else {
      throw new MfError("E_INTERNAL", `param ${type}.${key} has a type the brief schema does not support`, "add the type to paramAnswerSchema");
    }
    fields[key] = v.describe(field.description ?? key).optional();
  }
  return z.strictObject(fields);
}

export function briefAnswerSchema(type: string, vocab: Vocabulary) {
  const tag = (axis: (typeof AXES)[number]) => z.enum(vocab[axis] as [string, ...string[]]);
  return z.strictObject({
    hook: z.string().min(1).max(80).describe("On-screen question or stakes shown from frame 0, 2-8 words"),
    beats: z.array(z.string().min(1).max(200)).min(3).max(8).describe("What happens, in order, with rough times"),
    payoff: z.string().min(1).max(200).describe("The ending the viewer waits for"),
    title_idea: z.string().min(1).max(100).describe("A title for the Short"),
    params: paramAnswerSchema(type),
    duration_s: z.number().min(10).max(60).describe("Max length in seconds"),
    seed_candidates: z.int().min(10).max(60).describe("Seeds the seed search tries"),
    concept: z.strictObject(Object.fromEntries(AXES.map((a) => [a, tag(a)])) as Record<(typeof AXES)[number], z.ZodEnum>),
  });
}

export type BriefAnswer = {
  hook: string;
  beats: string[];
  payoff: string;
  title_idea: string;
  params: Record<string, unknown>;
  duration_s: number;
  seed_candidates: number;
  concept: Record<(typeof AXES)[number], string>;
};

// ---------------------------------------------------------------- channel facts

interface ChannelFacts {
  file: string;
  json: Record<string, unknown> & { name?: string; style?: string; titles?: { target_max_chars?: number } };
}

export function loadChannel(dir: string): ChannelFacts {
  const file = path.join(dir, "channel.json");
  if (!fs.existsSync(file)) throw new MfError("E_FILE_NOT_FOUND", `${file} does not exist`, "pass the channel folder (the one with channel.json) as --channel");
  try {
    return { file, json: JSON.parse(fs.readFileSync(file, "utf-8")) };
  } catch (err) {
    throw new MfError("E_JSON_PARSE", `${file}: ${(err as Error).message}`, "fix the JSON syntax");
  }
}

function sceneInfo(type: string): { title: string; hook: string } {
  const plugin = registry.get("scene", type);
  if (!plugin) throw new MfError("E_SCENE_UNKNOWN", `no scene "${type}"`, "see `mf scene list`");
  const s = plugin.create({});
  return { title: s.title, hook: s.defaultHook };
}

// ---------------------------------------------------------------- brief

export function buildBriefPrompt(make: MakeInputs): string {
  const ch = loadChannel(make.channel);
  const vocab = loadVocabulary();
  const recent = newestFirst(loadRegister(registerFromChannel(ch.file), vocab)).slice(0, RECENT_WINDOW);
  const info = sceneInfo(make.type);
  const params = hasParamSchema(make.type) ? describeSceneParams(make.type).map((l) => `- ${l}`) : ["- (none: this scene takes no params; give {})"];
  const titleMax = ch.json.titles?.target_max_chars ?? 60;
  return [
    "mf stage: brief",
    "",
    `You plan one YouTube Short for the channel "${ch.json.name ?? "?"}" (${ch.json.style ?? "code-made 2D physics simulations"}).`,
    "Every frame is made by code; there is no narration. Answer only with the JSON the schema asks for.",
    "",
    `Idea from the user: ${make.idea}`,
    `Scene type: ${make.type} ("${info.title}"; its default hook: "${info.hook}")`,
    "",
    "Params you may set (leave one out to keep the live default):",
    ...params,
    "",
    "Rules:",
    "- hook: the question or stakes on screen from frame 0, 2-8 words; no intro.",
    "- beats: 3-8 short lines; something happens in the first second, nothing stands still for 3 s, the payoff comes late (after 70%).",
    "- duration_s: the max length; Shorts are best at 15-35 s. seed_candidates: 30 unless the idea needs a rare outcome (up to 60).",
    `- title_idea: at most ${titleMax} characters, honest (the video must deliver it).`,
    `- concept: one tag per axis from the lists below. The new video must differ on at least ${MIN_DIFF_AXES} axes from each recent video.`,
    "",
    "Concept tags:",
    ...AXES.map((a) => `- ${a}: ${vocab[a].join(", ")}`),
    "",
    `Recent videos (newest first, ${recent.length}):`,
    ...recent.map((r) => `- ${r.date} ${r.title} | ${AXES.map((a) => r.axes[a]).join(" / ")}`),
  ].join("\n");
}

export function sceneFromBrief(a: BriefAnswer, make: MakeInputs, runId: string): Record<string, unknown> {
  const ch = loadChannel(make.channel);
  const scene = {
    schema: "scene",
    version: "0.1.0",
    id: runId,
    ...(typeof ch.json.id === "string" ? { channel: ch.json.id } : {}),
    type: make.type,
    params: a.params,
    seed_search: { count: a.seed_candidates },
    format: "9:16",
    fps: 60,
    duration_s: a.duration_s,
    theme: DEFAULT_THEME,
    concept: a.concept,
  };
  const res = validateContract("scene", scene);
  if (!res.ok) throw new MfError("E_INTERNAL", `the scene made from the brief is invalid: ${res.errors[0]}`, "this is a framework bug");
  return scene;
}

export function briefMarkdown(a: BriefAnswer, make: MakeInputs): string {
  return [
    `# Brief: ${a.title_idea}`,
    "",
    `Idea: ${make.idea}`,
    `Scene: ${make.type}`,
    "",
    `**Hook (frame 0):** ${a.hook}`,
    "",
    "**Beats:**",
    ...a.beats.map((b, i) => `${i + 1}. ${b}`),
    "",
    `**Payoff:** ${a.payoff}`,
    "",
    `**Params:** ${JSON.stringify(a.params)}  `,
    `**Length:** up to ${a.duration_s} s; seed search over ${a.seed_candidates} seeds  `,
    `**Concept:** ${AXES.map((x) => `${x} ${a.concept[x]}`).join(", ")}`,
    "",
    "Check this brief. To change the video, edit the run's scene.json (not this file), then `mf run resume <id>`.",
    "",
  ].join("\n");
}

export const briefStage: PreSceneStageDef = {
  name: "brief",
  deps: [],
  needsScene: false,
  agentStage: true,
  workingCopy: { from: "scene.json", to: "scene.json" },
  inputs: (o) => ({ type: o.make?.type, idea: o.make?.idea, prompt_version: BRIEF_PROMPT_VERSION, model: BRIEF_MODEL }),
  async run(ctx) {
    const make = ctx.options.make;
    if (!make) throw new MfError("E_INTERNAL", "the brief stage runs only in a make run", "this is a framework bug");
    const runId = path.basename(ctx.runDir);
    const prompt = buildBriefPrompt(make);
    fs.writeFileSync(path.join(ctx.workDir, "prompt.txt"), prompt + "\n");
    const { data } = await callAgent({ stage: "brief", runId, prompt, schema: briefAnswerSchema(make.type, loadVocabulary()), model: BRIEF_MODEL, signal: ctx.signal });
    const answer = data as BriefAnswer;
    fs.writeFileSync(path.join(ctx.workDir, "answer.json"), JSON.stringify(answer, null, 2) + "\n");
    fs.writeFileSync(path.join(ctx.workDir, "scene.json"), JSON.stringify(sceneFromBrief(answer, make, runId), null, 2) + "\n");
    fs.writeFileSync(path.join(ctx.workDir, "brief.md"), briefMarkdown(answer, make));
  },
};
