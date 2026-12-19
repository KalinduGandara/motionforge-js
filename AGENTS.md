# AGENTS.md

Manual for coding agents (Claude Code, Codex, any other) working in motionforge-js.
It lists every command, contract, error code and rule. Keep it in step with the code:
`tests/agents-md.test.ts` fails when a command, error code or contract is missing here.

## What this repo is

A deterministic 2D physics video engine in TypeScript: Rapier2D (deterministic build) for
physics, skia-canvas for frames, node-web-audio-api for sound, HyperFrames for the editorial
finish. Same scene + same seed + same params = same simulation, same events, same audio.
It makes the Shorts for the Kinetic Loops channel. Uploads are done by a person, by hand.

## Setup and checks

Node and npm versions are pinned in `package.json` `engines` and `env.lock.json`.

| Command | What it does |
|---|---|
| `npm ci` | Install the locked dependencies |
| `npm run setup-audio` | Generate the sound assets in `assets/sfx` (also runs before `npm test`) |
| `npm test` | All tests (vitest) |
| `npm run typecheck` | TypeScript check, no output files |
| `npm run env:lock` (`-- --check`) | Write (or check) `env.lock.json` against this machine |
| `npm run licences` (`-- --check`) | Licence inventory check against `registry/licences.json`; 0 problems expected |
| `npm run contracts` (`-- --check`) | Write (or check) `contracts/*.schema.json` from the zod contracts |
| `npm run mf -- doctor` | Machine check before a render (see below) |
| `npx tsx scripts/qa-defects.ts <clean.mp4...>` | QA defect-injection kit (see QA): makes one bad copy per defect, checks that its target check fails. `--out`, `--report <dir>`, `--only a,b`, `--force`. Exit 1 when a target is missed |

Run `npm test`, `npm run typecheck`, `npm run env:lock -- --check`, `npm run licences -- --check`
and `npm run contracts -- --check` before you call a change done.

## Commands

Two CLIs. `mf` is the framework CLI; new commands go there. `mfjs` is the older render CLI;
its commands move to `mf` milestone by milestone. Run them with `npm run mf -- ...` and
`npm run mfjs -- ...` (or `npx tsx src/cli/mf.ts ...`, `npx tsx src/cli.ts ...`).

### `mf` (src/cli/mf.ts)

Form: `mf <noun> <verb> [args] [--json]`.

| Command | What it does |
|---|---|
| `mf doctor` | Checks node, ffmpeg, ffprobe, env lock, bundled fonts, audio assets, studio folder. Fails with `E_DOCTOR_FAILED` and still returns every check |
| `mf scene list` | All registered scenes (24) with title and their `--set` params |
| `mf contract list` | Contract names |
| `mf contract describe <name>` | JSON Schema of one contract. Read this instead of the source |
| `mf contract validate <name> <file>` | Check a `.json` file, or a `.jsonl` file row by row |
| `mf novelty check <scene.json>` | Novelty gate on the scene's `concept`: exit 3 (`E_GATE_FAILED`) for a near copy of a recent video or a too-big mechanism cluster; names the colliding axes and what to change. `--channel <channel.json>` (reads its `concept_register`) or `--register <concepts.jsonl>` |
| `mf qa check <video.mp4>` | Advisory quality checks on one MP4; writes `<name>.qa.json` next to it (`qa` contract). `--out <file>`, `--platforms <platforms.json>` (safe box = strictest `safe_zone`), `--run <id>`, `--no-cache`. Exit 0 even when checks fail (all advisory) |
| `mf release check <video>` | Platform limits + licence gate for a video and its `<name>_post.json` (Python release tool, in place). Exit 3 (`E_GATE_FAILED`) on an error; issues carry `code` and `hint`. `--channel <dir>`, `--platforms` |
| `mf release pack <video>` | Release folder (`UPLOAD.md`, `release.json`) plus `<folder>/<platform>/pack.json` (`pack` contract). `--channel`, `--run <id>` (run_id, framework_version, qa_ref), `--concept <id>`, `--slot`, `--tz`, `--platforms`, `--out`, `--force`. Exit 3 when a platform is blocked (packs are still written) |
| `mf release done <folder>` | Record an upload: `--platform` (required), `--url`, `--video-id`, `--out`; updates that release's pack.json upload block |
| `mf release import <folders...>` | One-time import of old `release.json` files into pack.json; folders with packs are skipped. Missing facts say "not recorded"; an unknown AI label is `null` |
| `mf analytics template <release>` | Fill-in file for one day-3 or day-7 read of an uploaded YouTube Short, in `<channel>/analytics/paste/<video_id>-day<N>.txt`. `--day 3\|7` (default: the first read not stored), `--channel`, `--force` (overwrite the file) |
| `mf analytics paste <file>` | Check a filled file and append a `read` row to `<channel>/analytics/reads.jsonl`. The upload (release, upload time, time zone) is looked up by video id in the channel's packs, not taken from the file. Refuses a read taken before its day (`E_READ_EARLY`) and a read already stored (`E_READ_EXISTS`) unless `--force` (the new row wins); a bad line or value is `E_PASTE_INVALID` |
| `mf analytics status` | Uploads and their reads; `gaps` lists each missing read, each planned upload more than 24 h past its time with no video id, an upload with no upload time, and an unreadable pack. `--channel` (default: the folder with channel.json above here, else `$RELEASE_CHANNEL`) |
| `mf run make <type>` | One Short from a scene type and an idea, to a release pack (AGE-6): `--idea <text>` (required), `--channel <dir>` (else `$RELEASE_CHANNEL`), `--id` (default `<date>_<type>`), `--slot 'YYYY-MM-DD HH:MM'`, `--raw-only`. Stops after the brief for your check (exit 0, "PAUSED"); `mf run resume` goes on. See Runs |
| `mf run start <scene.json>` | Create a run folder from a scene file and run its stages. `--id <id>` (default: the scene's `id`, else `<date>_<type>_<seed>`), `--raw-only` (skip the HyperFrames finish) |
| `mf run resume <id>` | Continue a run. Stages with the same inputs and unchanged outputs are skipped; a finished run does nothing |
| `mf run status <id>` | Stage table of a run, plus audit gaps (should be none) |

Output: with `--json`, exactly one JSON object on stdout:
`{"ok": bool, "data": ..., "error": null | {"code", "message", "hint"}}`.
On an error, `data` may still carry partial results (for example the doctor checks).
Without `--json`: readable text on stdout, errors as `CODE: message` plus `hint:` on stderr.
Always pass `--json` when a program reads the output.

### `mfjs` (src/cli.ts)

| Command | What it does |
|---|---|
| `mfjs list` | Scene ids and titles as JSON |
| `mfjs find [sceneId]` | Seed search: tries `--candidates` seeds (default 30) from `--seed` (default 42), prints the top 5 with pacing checks, writes the full report to `--report` (default `output/search.json`). Also `--set`, `--spec`, `--duration`, `--score` |
| `mfjs render [sceneId]` | Render one scene to `-o` (default `output/scene.mp4`). No `--seed` = seed search first (writes `<out>.search.json`). Options: `--set k=v` (repeatable), `--spec file`, `--aspect 9:16\|16:9`, `--fps`, `--duration`, `--raw-only`, `--quality draft\|looks\|final`, `--supersample 1-2`, `--candidates`, `--score`, `--outro` / `--no-outro` (default: off for 9:16 Shorts) |
| `mfjs compile` | Render several scenes (`--scenes a,b,c`) and join them into one HyperFrames compilation. Options: `--aspect`, `--fps`, `--quality`, `--target-min`, `--target-max`, `--max-duration`, `--reuse`, `-o` |
| `mfjs describe <contract>` | Older form of `mf contract describe`; `--validate <file>` checks a file |

Files a render writes next to the output: `<name>.raw.mp4` (when the editorial finish runs),
`<name>.raw.wav`, `<name>.master.wav`, `<name>.telemetry.json` (audio events, scene params),
`<name>.metrics.json` (pacing; `metrics` contract), `<name>.search.json` (only after a seed
search), and a `hf_<scene>_<aspect>/` folder for the HyperFrames composition.
`mfjs` errors print `error CODE: message` and `hint:` on stderr with exit 2.

### Scene params and specs

Five scene types take typed params (`src/scenes/params.ts`): escape-rings, block-race,
exponential-boss, gate-drop, orb-survivor. `mf scene list` shows them with ranges.
Defaults are the live Short settings, so no params = the same video as before.
A spec file (`specs/*.json`, see `specs/README.md`) holds `scene`, `aspect`, `seed`,
`durationSec`, `params`. Order: a flag typed on the command line > the spec > the default;
`--set` wins over the spec's `params`. Unknown keys fail with a hint that lists the valid keys.

## Exit codes

| Exit | Meaning |
|---|---|
| 0 | ok |
| 2 | user error (bad input; fix the command or the file) |
| 3 | gate fail (a gating check failed) |
| 4 | budget or STOP (stop and tell the user) |
| 5 | tool failure (missing program, failed stage, framework bug) |

## Error codes

Closed list in `src/core/errors.ts`. Every error has a code, a message with the real values,
and a hint with a concrete fix. A code that is not in the list throws at once: add new codes
there first, then here.

| Code | Exit | Meaning |
|---|---|---|
| `E_USAGE` | 2 | unknown command, option or missing argument |
| `E_FILE_NOT_FOUND` | 2 | an input file does not exist |
| `E_JSON_PARSE` | 2 | an input file is not valid JSON |
| `E_CONTRACT_UNKNOWN` | 2 | no contract has this name |
| `E_CONTRACT_INVALID` | 2 | a file does not match its contract |
| `E_SET_SYNTAX` | 2 | `--set` is not key=value |
| `E_SCENE_NO_PARAMS` | 2 | this scene takes no `--set` params yet |
| `E_SCENE_PARAM_UNKNOWN` | 2 | the scene has no param with this name |
| `E_SCENE_PARAM_INVALID` | 2 | a param value is out of range or of the wrong type |
| `E_SPEC_INVALID` | 2 | a scene spec file is wrong |
| `E_SCORE_CONFIG` | 2 | a seed-search score config is wrong |
| `E_SCENE_UNKNOWN` | 2 | no scene has this id |
| `E_RUN_EXISTS` | 2 | a run with this id already exists (use `mf run resume`) |
| `E_RUN_UNKNOWN` | 2 | no run has this id |
| `E_RUN_LOCKED` | 2 | another process is running this run now |
| `E_CONCEPT_MISSING` | 2 | the scene has no `concept`, or channel.json has no `concept_register` |
| `E_CONCEPT_TAG_UNKNOWN` | 2 | a concept tag is not in `registry/concept-axes.json` |
| `E_PASTE_INVALID` | 2 | a filled analytics paste file has a bad line or value |
| `E_READ_EARLY` | 2 | a day-3 or day-7 read was taken before its day |
| `E_READ_EXISTS` | 2 | this day-3 or day-7 read is already stored |
| `E_GATE_FAILED` | 3 | a gating check failed |
| `E_BUDGET` | 4 | the run would go over its usage budget |
| `E_STOPPED` | 4 | a STOP file asked the run to stop |
| `E_INTERRUPTED` | 4 | the run got SIGTERM or SIGINT; resume it |
| `E_LIMIT_NEAR` | 4 | agent calls in the last 7 days reached 80% of the weekly cap; resume after the reset |
| `E_TOOL_MISSING` | 5 | a required program (ffmpeg, ffprobe, node) is not found |
| `E_TOOL_FAILED` | 5 | a program or stage failed while running |
| `E_AGENT_FAILED` | 5 | an agent call (`claude -p`) failed, timed out or gave no JSON result |
| `E_AGENT_SCHEMA_FAIL` | 5 | an agent call's answer did not match its schema, also after one retry |
| `E_DOCTOR_FAILED` | 5 | `mf doctor` found a problem with this machine |
| `E_REGISTRY_DUPLICATE` | 5 | two plugins of one kind use the same id (framework bug) |
| `E_INTERNAL` | 5 | a bug in the framework, not the user's input |

## Contracts

zod schemas in `src/contracts/`, exported to `contracts/*.schema.json` for other languages.
Get the full schema with `mf contract describe <name> --json`; check a file with
`mf contract validate <name> <file> --json`.

| Contract | What it holds |
|---|---|
| `scene` | One video setting: type, params, seed or seed search, format, theme |
| `events` | Sim output events: t, class, intensity, material, x, y, id (sorted by t, unique ids) |
| `metrics` | Pacing numbers of one run (first event, longest quiet stretch, events/s, payoff) |
| `qa` | Check results; the summary lists exactly the failed gating checks |
| `pack` | Release pack for one platform (`0.2.0`: `title` null on TikTok/Instagram, where `description` is the caption; `imported_from`) |
| `state` | Run state; a failed stage needs `{code, hint}`; `0.3.0` adds the stage name `release_text` |
| `usage` | One row per agent call attempt (`<studio>/stores/usage.jsonl`); version `0.2.0` adds `ok`, `error_code`, `attempt`, `cost_usd_est` |
| `concept` | One row of a channel's concept register: id, scene, title, status, date, the 6 axis tags |
| `read` | One day-3 or day-7 read of an uploaded YouTube Short (`<channel>/analytics/reads.jsonl`): video id, release, day, read time, age, views, % viewed, view duration, viewed vs swiped, likes, comments, shares, subscribers |

Rules: every file carries `schema` and `version` (now `0.1.0`; `usage`, `pack` `0.2.0`; `state` `0.3.0`); only major 0 is accepted;
objects are strict (unknown keys fail); keys are snake_case. Gap: the cross-field rules
(one of seed / seed_search, sorted events, qa summary) are checked by zod only; the exported
JSON Schema does not carry them.

## Novelty gate

Every video has a fingerprint of 6 axes: `mechanism`, `rule`, `outcome`, `look`, `sound`,
`title_pattern`. Tags come from `registry/concept-axes.json` (add a tag there before using it).
The channel's register (`concepts.jsonl` in the channel folder, one `concept` row per live or
scheduled video) is the history. A scene gives its own fingerprint in `scene.json` `concept`.

`mf novelty check` fails when:
- the new concept differs on fewer than 3 axes from any of the last 10 videos (by date), or
- its mechanism would be over 40% of the last 30 videos (new one included); this rule counts
  only from 10 videos, below that the share is reported only.

Thresholds are estimates; tune after 30 videos. Add a row to the register when a video is
scheduled. No model is used: the check is plain code.

## Runs

`mf run` makes one video per run folder, `<studio>/runs/<id>/`:

| File | What |
|---|---|
| `scene.json` | What to make (`scene` contract). Edit it and `mf run resume` to change the run. In a make run the brief stage writes it |
| `post.json` | Make runs only: the release text (export-pack `_post.json` form). Edit it and resume to change the pack |
| `options.json` | Run options: `raw_only`; make runs also `make` {`type`, `idea`, `channel` (absolute), `slot`} |
| `state.json` | Stage table (`state` contract), written after every change; `approvals.brief` is set by resume |
| `audit.jsonl` | Append-only: run start/end, stage start/end/skip, pause, STOP. Every stage start has an end |
| `stages/<name>/` | Each stage's outputs, with `log.txt` from its subprocess |

Two stage tables (`src/run/stages.ts`, `src/run/make.ts`):

- `mf run start`: `seed_search` (`mfjs find`; skipped when the scene has a fixed `seed`) and
  `render` (`mfjs render` with the chosen seed, output `stages/render/short.mp4`).
- `mf run make` (`options.json` has `make`; resume picks this table by it):

| Stage | Does | Writes |
|---|---|---|
| `brief` | Agent call (sonnet, no tools): idea + scene type + param ranges + concept vocabulary + the 10 newest register rows -> hook, beats, payoff, title idea, params, duration, concept | `prompt.txt`, `answer.json`, `scene.json` (seed search), `brief.md` |
| `novelty` | Novelty gate on `scene.json` `concept` against the channel register; fail = exit 3. Runs again only when the concept changes (not when the register does, so the Short's own row never collides) | `novelty.json` |
| (pause) | Run stops here, exit 0, "PAUSED". Read `stages/brief/brief.md`, edit `scene.json` if needed, then `mf run resume <id>`. A run that stopped before this point (failed brief, STOP, kill) still pauses here on resume | |
| `seed_search`, `render` | As in `mf run start` | |
| `qa` | qa v0 on the render (safe box from the channel's platforms file); advisory, never fails the stage | `qa.json` |
| `release_text` | Agent call (haiku, no tools): brief.md + params -> titles, captions, hashtags, pinned comment. Code fills how-made line, `ai_used` false, `assets` (inventory fonts/samples/music in use), licence lines, slot, YouTube category and made-for-kids | `prompt.txt`, `answer.json`, `short_post.json` |
| `pack` | Release tool `pack --force` into `<channel>/releases/` (post.json + cover times at the middle when missing), then pack.json per platform with run_id and qa_ref (`concept_id` null). Slot: `post.json` `upload_slot`, else the earlier pack's slot, so a rebuild keeps the folder and its upload records. A blocked platform = `E_GATE_FAILED`: fix `post.json`, resume | `pack.json` (folder, packs, ok, slot, tz), `<id>_post.json` |

Make-run rules:

- Working copies: when `brief` / `release_text` is done, its `scene.json` / `short_post.json` is
  copied to the run folder (`scene.json` / `post.json`) only if that file is missing. Edits are kept;
  delete the file to take the stage's answer again.
- Agent stages (`brief`, `release_text`): their `inputs_hash` has the prompt version and model
  instead of the code identity, so a code change does not repeat a model call. `release_text`
  does not depend on the render, so a re-render does not repeat it either. Two agent calls per
  Short; the review call comes later (AGE-9).
- The pause is only in make runs; `mf run start` runs never pause. `--json` output carries
  `paused` {`after`, `approval`} and, once the pack stage is done, `release_folder`.
- Agent stages read every file they need (channel, vocabulary, licence inventory) before the call,
  so a bad file fails without a call.
- Nothing is uploaded and the concept register is not written: add the register row by hand
  when the Short is scheduled, upload by hand, then `mf release done`.

All runs:

- Skip rule: a stage is skipped when its `inputs_hash` is the same and its outputs are unchanged.
  The hash covers the scene fields the stage reads, the outputs of the stages it depends on,
  and the code (git commit plus any uncommitted changes). So any code change runs stages again
  (agent stages excepted, see above).
- STOP: a file named `STOP` in the studio folder (all runs) or in the run folder (one run)
  halts the run before the next stage, exit 4 (`E_STOPPED`). Delete it, then `mf run resume`.
- Kill: on SIGTERM / SIGINT the running stage is killed and recorded as failed
  (`E_INTERRUPTED`, exit 4). After a hard kill, resume stops any leftover subprocess first.
  A stage writes into `stages/<name>.tmp/`, renamed only on success, so nothing needs cleaning by hand.
- A render never runs inside an agent call: the orchestrator starts it as a subprocess.

## Agent calls

Every model call goes through `callAgent()` in `src/agent/call.ts`. Never start `claude` another way.

- It runs `claude -p` with the Pro login (no `--bare`, no API key): `--output-format json`,
  `--json-schema` (from a zod schema; the answer is checked again with zod), `--model` per call
  (haiku, sonnet, opus), `--tools` (default none), `--max-turns` (default 3; a schema answer
  needs 2), `--no-session-persistence`, a timeout (default 300 s). The prompt goes in on stdin.
- One row per attempt in `<studio>/stores/usage.jsonl` (`usage` contract), failed ones too.
- Retries: once when the answer does not match the schema (then `E_AGENT_SCHEMA_FAIL`), once
  when claude exits 143 (then `E_AGENT_FAILED`). A timeout or other failure is not retried.
- Budget check before every attempt, from the rows of the last 7 days (rolling):
  5 calls per video run (`E_BUDGET`), 2 calls per week outside runs (`E_BUDGET`), and the stop
  rule: no new call once the week has 14 calls, 80% of 17 (`E_LIMIT_NEAR`). Counts are calls,
  not tokens: a script cannot read the Pro weekly %, so also check `/usage` by hand.
- Run agent calls one after another, never in parallel: the budget check would not see a call
  that has not finished yet.
- On timeout or abort the whole process group of `claude` is killed (tools it started too).
- `MF_CLAUDE_BIN` points to another `claude` program (tests use a fake one).

## QA

`mf qa check` reads only the MP4 (ffprobe + ffmpeg; about 1-5 s for a 25 s Short). Analysis
is cached by file hash in `<studio>/qa/cache/`. Code: `src/qa/analyze.ts` (numbers),
`src/qa/checks.ts` (thresholds, codes, hints).

| Check | Pass when (start value, not yet calibrated) |
|---|---|
| `Q-04.*` | yuv420p; primaries, transfer and matrix tagged bt709; range tagged tv |
| `Q-06.*` | 60 or 30 fps; decoded frames = fps x duration +/- 1; no black or frozen stretch > 0.1 s |
| `Q-13.*` | first visible change <= 1.0 s; no stretch without visible change > 3 s |
| `Q-14.*` | <= 10% of the motion, and <= 10% of the outside area (p95), outside the safe box (x 120-960, y 270-1250 at 1080x1920; only checked on 9:16) |
| `Q-19.flashes` | <= 3 flashes in any 1 s (WCAG 2.3.1; luma stand-in, frame to frame, no red-flash test) |
| `Q-09.*` | -14 +/- 1 LUFS; true peak <= -1 dBTP; 0 clipped samples; LRA 4-8 LU |
| `Q-11.*` | no silence below -50 dBFS > 0.5 s; energy above 8 kHz >= -50 dB of the total |

Every check is `advisory`: `qa` never blocks a release until the calibration sitting (QUA-6).
A failed check has a `code` (for example `Q14_SAFE_ZONE`) and a `hint` with what to change.
The safe-zone check cannot tell text from other content; it sees motion and non-background pixels.
`qa` reads the container colour tags (what ffprobe shows), not the H.264 VUI tags; a mismatch
between the two is not detected.

Defect-injection kit (`src/qa/defects.ts`, `scripts/qa-defects.ts`): 15 defects made with
ffmpeg from a clean clip, each aimed at one or more checks. Per target the outcome is
`proven` (fails on the bad copy, passes on the clean one), `missed`, `clean already fails`
or `skip`. Bad copies go to `<studio>/qa/defects/` (about 85 MB per clean clip); the report
is `qa-defects.md` + `qa-defects.json`. Not covered by qa v0: a 30 ms A/V shift, banding
from no dither. Opt-in test: `MF_SLOW_TESTS=1` (`MF_QA_CLEAN_CLIP` picks the clip).

## Analytics reads

Every uploaded Short gets two reads typed in by the user from YouTube Studio: day 3 and day 7.
The video id comes from `mf release done` (it is written into the pack's `upload` block).
Routine: `mf analytics status` shows what is due; `mf analytics template <release>` writes the
fill-in file; the user fills it; `mf analytics paste <file>` stores it. A read is due from
upload + N x 24 h; a late read still counts (late = more than (N + 1) x 24 h; `age_h` says how late).
Blank fields stay null; Studio's "—" also means null. Numbers as Studio shows them: `1,234`, `74%`
(percent fields), `0:13` (duration), `+3` (subscribers). Comments in the file start with `# `.
`reads.jsonl` is append-only; when a read is pasted again with `--force`, the last row wins.
YouTube only for now. The Studio exports (`results.jsonl`, ANA-1 Python importer, camelCase
keys) are a separate store. Code: `src/analytics/reads.ts`. No agent call.

## Release packs

`mf release` runs the Python release tool of the videos repo **in place** (never copied):
`uv run --project $MF_RELEASE_TOOL release <verb> --json`. Default tool folder:
`<studio>/../related/videos/release`. The tool writes `release.json`; `src/release/convert.ts`
turns it into one `pack.json` per platform. Licences: `assets` ids from post.json, and ids in
brackets in the free-text licence lines (for example `(font:arial)`), are looked up in
`registry/licences.json`; other lines are kept as id `legacy`. Paths in a pack are relative
to the release folder. Nothing here uploads.

## Data folder

Runs, stores and releases go in the studio folder: `$MF_STUDIO`, else `../../studio` from
this repo (the workspace's `work/studio/`). `mf doctor` checks it exists and is writable.
Rendered videos are not committed; they are made again from scene + seed + params.

## Rules

### Live-tool edit rule

This repo makes live videos. Every change to render code follows these steps:

1. A "last good" snapshot exists (local git tag, for example `last-good-2026-12-12`; not pushed).
2. Versions stay pinned (`package.json`, `env.lock.json`).
3. Quick fixes: **one per session**. Each one is accepted only after a before/after render of
   one scene is compared (stills, plus `qa` numbers once `mf qa` exists). Compare events,
   telemetry and audio; video bytes differ run to run from libx264 threading (invisible),
   so do not compare mp4 hashes.
4. No live-tool edit in the 2 days before a planned upload. Work that must go on then is done
   on a side branch and merged after the upload.
5. After any edit, render one Short and look at it before the next post. If it fails, revert
   from the snapshot.

### Budget

`callAgent()` enforces the call counts of this table (see Agent calls). The weekly %
limits are not visible to code: check `/usage` by hand.

| Budget | Limit |
|---|---|
| Agent calls per video | 3 (brief+spec, review, release text); hard cap 5 with critic rounds |
| Weekly calls outside videos | 2 (ideas, learn) |
| Calls per week at 3 Shorts | about 11, at most 17 |
| Stop rule | pause the pipeline when `usage.jsonl` shows 80% of the weekly allowance; say "resume after reset" |
| Routines (ideas research, learn, scheduled runs) | may start only after the allowance is measured and the budget guard enforces it |

Per Short: a variant Short uses at most 1% of the weekly limit, a new-idea Short at most 3%,
up to 5 agent calls and at most 3 raw test renders. Use the Pro login only: no API key,
no `--bare`. Pass file paths to agent calls, not file contents.

### Other rules

- AI: every frame is made by code. No AI video, upscaling or frame interpolation. See `ai-policy.md`.
- Quality: automatic checks plus the user's own review. Never pass a video on agent judgement alone.
- Publishing: nothing here uploads. There is no upload step; a person uploads by hand.
- Licences: every font, sample, model and library in use has a record in `registry/licences.json`.
  New fonts must be bundled in `assets/fonts/` and registered in `src/render/fonts.ts`.
- Git: do not commit or push unless the user asks. No AI attribution trailers in commit messages.
- New error: add the code to `src/core/errors.ts` and to the table above. New contract: add it to
  `src/contracts/index.ts`, run `npm run contracts`, and add it to the table above.
  New `mf` command: add it to the `mf` table above.

## Layout

| Path | What |
|---|---|
| `src/cli/` | `mf` CLI: `mf.ts`, `envelope.ts`, `doctor.ts` |
| `src/cli.ts` | `mfjs` CLI |
| `src/release/` | `mf release`: tool runner, release.json -> pack.json |
| `src/analytics/` | `mf analytics`: day-3 / day-7 reads |
| `src/qa/` | `mf qa check`: analysis and checks; `defects.ts` the defect-injection kit |
| `scripts/` | Repo scripts (`qa-defects.ts`, ...) |
| `src/agent/call.ts` | Agent-call wrapper and budget guard |
| `src/run/` | Run orchestrator, stage tables (`stages.ts`), agent stages (`agent-stages.ts`), `mf run make` (`make.ts`) |
| `src/core/` | errors, seed finder, pacing, config, env lock, telemetry, RNG, clock |
| `src/contracts/` | zod contracts; `contracts/` holds the exported JSON Schemas |
| `src/scene/registry.ts` | Plugin registry (scenes now) |
| `src/scenes/` | The scenes; `index.ts` registers them, `params.ts` holds the param schemas |
| `src/physics/`, `src/render/`, `src/audio/`, `src/editorial/`, `src/preview/` | Physics, frames + export, sound + mastering, HyperFrames finish, browser preview |
| `specs/` | Scene spec files |
| `registry/licences.json` | Licence inventory |
| `assets/` | Bundled fonts, generated sound assets |
| `tests/` | vitest tests and fixtures |
