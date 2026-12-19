/**
 * Novelty gate v0 (ANA-2, G-24). Plain code, no model: a new video's concept (6 axis tags) is
 * compared with the channel's concept register.
 *
 * Rules (thresholds are estimates, A-02; tune after 30 videos):
 * - near copy: it must differ on at least MIN_DIFF_AXES of the 6 axes from each of the last
 *   RECENT_WINDOW register rows (by date);
 * - cluster: a cluster = videos with the same mechanism (user choice). Its share among the last
 *   CLUSTER_WINDOW videos, the new one included, must not be over MAX_CLUSTER_SHARE. The rule
 *   counts only when that window holds at least CLUSTER_MIN_VIDEOS videos (user choice);
 *   below that the share is reported only.
 * The inspirations check (A-17) comes with ANA-4, where inspirations are first logged.
 */
import fs from "node:fs";
import path from "node:path";

import { AXES, type Axis } from "../contracts/concept.js";
import { validateContract } from "../contracts/index.js";
import { REPO_ROOT } from "../core/env-lock.js";
import { MfError } from "../core/errors.js";

export const MIN_DIFF_AXES = 3;
export const RECENT_WINDOW = 10;
export const CLUSTER_WINDOW = 30;
export const MAX_CLUSTER_SHARE = 0.4;
export const CLUSTER_MIN_VIDEOS = 10;

export type Axes = Record<Axis, string>;

export interface ConceptRow {
  concept_id: string;
  scene: string;
  title: string;
  status: "live" | "scheduled";
  date: string;
  axes: Axes;
}

export type Vocabulary = Record<Axis, string[]>;

export const VOCAB_PATH = path.join(REPO_ROOT, "registry", "concept-axes.json");

export function loadVocabulary(file = VOCAB_PATH): Vocabulary {
  const raw = JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, unknown>;
  const vocab = {} as Vocabulary;
  for (const axis of AXES) {
    const tags = raw[axis];
    if (!Array.isArray(tags) || !tags.every((t) => typeof t === "string")) {
      throw new MfError("E_INTERNAL", `${file}: axis "${axis}" is not a list of tags`, "fix registry/concept-axes.json");
    }
    vocab[axis] = tags;
  }
  return vocab;
}

/** Tags not in the vocabulary, as "axis=tag". */
export function unknownTags(axes: Axes, vocab: Vocabulary): string[] {
  return AXES.filter((a) => !vocab[a].includes(axes[a])).map((a) => `${a}=${axes[a]}`);
}

function checkTags(axes: Axes, vocab: Vocabulary, where: string): void {
  const bad = unknownTags(axes, vocab);
  if (bad.length) {
    const a = bad[0]!.split("=")[0] as Axis;
    throw new MfError(
      "E_CONCEPT_TAG_UNKNOWN",
      `${where}: tag not in registry/concept-axes.json: ${bad.join(", ")}`,
      `use one of ${a}: ${vocab[a].join(", ")} (or add the new tag to registry/concept-axes.json)`
    );
  }
}

/** Read and check a concepts.jsonl register (contract + vocabulary + unique ids). */
export function loadRegister(file: string, vocab: Vocabulary): ConceptRow[] {
  if (!fs.existsSync(file)) throw new MfError("E_FILE_NOT_FOUND", `${file} does not exist`, "check the register path (channel.json concept_register, or --register)");
  const rows: ConceptRow[] = [];
  const ids = new Set<string>();
  fs.readFileSync(file, "utf-8")
    .split("\n")
    .forEach((line, i) => {
      if (!line.trim()) return;
      const where = `${file}:${i + 1}`;
      let data: unknown;
      try {
        data = JSON.parse(line);
      } catch (err) {
        throw new MfError("E_JSON_PARSE", `${where}: ${(err as Error).message}`, "fix the JSON on that line");
      }
      const res = validateContract("concept", data);
      if (!res.ok) throw new MfError("E_CONTRACT_INVALID", `${where}: ${res.errors[0]}`, "fix the row (see `mf contract describe concept`)");
      const row = res.data as ConceptRow;
      if (ids.has(row.concept_id)) throw new MfError("E_CONTRACT_INVALID", `${where}: concept_id "${row.concept_id}" is used twice`, "give each row its own concept_id");
      ids.add(row.concept_id);
      checkTags(row.axes, vocab, where);
      rows.push(row);
    });
  return rows;
}

/** Register rows newest first (by date; for the same date, later lines first). */
export function newestFirst(rows: ConceptRow[]): ConceptRow[] {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (a.r.date === b.r.date ? b.i - a.i : a.r.date < b.r.date ? 1 : -1))
    .map((x) => x.r);
}

export interface NearMatch {
  concept_id: string;
  title: string;
  date: string;
  /** Axes with the same tag as the candidate. */
  same: Axis[];
  differ: number;
}

export interface NoveltyResult {
  ok: boolean;
  /** One line per failed rule. */
  failures: string[];
  /** What to change, when it fails. */
  suggestions: string[];
  /** The last RECENT_WINDOW rows, closest first. */
  recent: NearMatch[];
  cluster: { mechanism: string; count: number; window: number; share: number; counted: boolean; limit: number };
}

export function checkNovelty(candidate: Axes, register: ConceptRow[], vocab: Vocabulary): NoveltyResult {
  checkTags(candidate, vocab, "scene concept");
  const ordered = newestFirst(register);

  const recent: NearMatch[] = ordered.slice(0, RECENT_WINDOW).map((r) => {
    const same = AXES.filter((a) => r.axes[a] === candidate[a]);
    return { concept_id: r.concept_id, title: r.title, date: r.date, same, differ: AXES.length - same.length };
  });
  recent.sort((a, b) => a.differ - b.differ);

  const failures: string[] = [];
  const suggestions: string[] = [];
  const near = recent.filter((m) => m.differ < MIN_DIFF_AXES);
  for (const m of near) {
    failures.push(`near copy of ${m.concept_id} ("${m.title}", ${m.date}): differs on ${m.differ} of ${AXES.length} axes (need ${MIN_DIFF_AXES}); same: ${m.same.join(", ")}`);
  }
  if (near.length) {
    // Axes to change: the colliding axes that are not the same for every video (look and sound
    // are one channel-wide value today, so changing them is rarely the intended fix).
    const counts = new Map<Axis, number>();
    for (const m of near) for (const a of m.same) counts.set(a, (counts.get(a) ?? 0) + 1);
    const allSame = new Set(AXES.filter((a) => register.every((r) => r.axes[a] === candidate[a])));
    const worst = Math.max(...near.map((m) => MIN_DIFF_AXES - m.differ));
    const order = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([a]) => a);
    const pick = [...order.filter((a) => !allSame.has(a)), ...order.filter((a) => allSame.has(a))];
    const usedRecently = (a: Axis) => new Set(ordered.slice(0, RECENT_WINDOW).map((r) => r.axes[a]));
    for (const a of pick.slice(0, Math.max(worst, 1) + 1)) {
      const fresh = vocab[a].filter((t) => !usedRecently(a).has(t) && t !== candidate[a]);
      suggestions.push(`change ${a} (now ${candidate[a]})${fresh.length ? `; not used in the last ${RECENT_WINDOW}: ${fresh.slice(0, 5).join(", ")}` : ""}`);
    }
    suggestions.unshift(`change at least ${worst} of the colliding axes`);
  }

  const window = [candidate, ...ordered.slice(0, CLUSTER_WINDOW - 1).map((r) => r.axes)];
  const count = window.filter((x) => x.mechanism === candidate.mechanism).length;
  const share = count / window.length;
  const counted = window.length >= CLUSTER_MIN_VIDEOS;
  const cluster = { mechanism: candidate.mechanism, count, window: window.length, share: Math.round(share * 1000) / 1000, counted, limit: MAX_CLUSTER_SHARE };
  if (counted && share > MAX_CLUSTER_SHARE) {
    failures.push(`cluster: mechanism ${candidate.mechanism} would be ${count} of the last ${window.length} videos (${Math.round(share * 100)}%, limit ${MAX_CLUSTER_SHARE * 100}%)`);
    const quiet = vocab.mechanism.filter((t) => !window.slice(1).some((x) => x.mechanism === t));
    suggestions.push(`use another mechanism${quiet.length ? `; not used in the last ${window.length - 1}: ${quiet.slice(0, 5).join(", ")}` : ""}`);
  }

  return { ok: failures.length === 0, failures, suggestions, recent, cluster };
}

/** Register path from a channel.json (`concept_register`, relative to that file). */
export function registerFromChannel(channelFile: string): string {
  if (!fs.existsSync(channelFile)) throw new MfError("E_FILE_NOT_FOUND", `${channelFile} does not exist`, "pass the channel's channel.json");
  const ch = JSON.parse(fs.readFileSync(channelFile, "utf-8")) as { concept_register?: unknown };
  if (typeof ch.concept_register !== "string") {
    throw new MfError("E_CONCEPT_MISSING", `${channelFile} has no "concept_register"`, 'add "concept_register": "concepts.jsonl" to channel.json, or pass --register');
  }
  return path.resolve(path.dirname(channelFile), ch.concept_register);
}
