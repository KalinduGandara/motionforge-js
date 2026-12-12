/**
 * `mf doctor`: is this machine ready to render? Fast, local, no network (P-2).
 * Checks: node and ffmpeg/ffprobe present, env.lock.json matches, bundled fonts and generated
 * audio assets present, studio data folder exists and is writable.
 */
import fs from "node:fs";
import path from "node:path";
import { LOCK_PATH, REPO_ROOT, collectEnv, diffEnv, readJson, runTool } from "../core/env-lock.js";
import { BUNDLED_FONTS } from "../render/fonts.js";

export interface DoctorCheck {
  id: string;
  ok: boolean;
  value: string;
  hint?: string;
}

/** Data folder for runs, stores and releases: $MF_STUDIO, else <workspace>/work/studio. */
export function studioDir(): string {
  return path.resolve(process.env.MF_STUDIO ?? path.join(REPO_ROOT, "..", "..", "studio"));
}

function tool(id: string, cmd: string): DoctorCheck {
  const v = runTool(cmd, ["-hide_banner", "-version"]);
  return v === null
    ? { id, ok: false, value: "not found", hint: `install ${cmd} and put it on PATH` }
    : { id, ok: true, value: v.split("\n")[0]!.trim() };
}

export function runDoctor(): { ok: boolean; studio: string; checks: DoctorCheck[] } {
  const checks: DoctorCheck[] = [];
  checks.push({ id: "node", ok: true, value: process.versions.node });
  checks.push(tool("ffmpeg", "ffmpeg"), tool("ffprobe", "ffprobe"));

  if (!fs.existsSync(LOCK_PATH)) {
    checks.push({ id: "env_lock", ok: false, value: "env.lock.json missing", hint: "run `npm run env:lock` on this machine" });
  } else {
    const problems = diffEnv(readJson(LOCK_PATH), collectEnv());
    checks.push(problems.length === 0
      ? { id: "env_lock", ok: true, value: "matches this machine" }
      : { id: "env_lock", ok: false, value: problems.slice(0, 3).join("; ") + (problems.length > 3 ? ` (+${problems.length - 3})` : ""),
          hint: "install the locked versions (nvm use; npm ci), or on a new machine run `npm run env:lock` and commit it" });
  }

  const fontDir = path.join(REPO_ROOT, "assets", "fonts");
  const missingFonts = Object.values(BUNDLED_FONTS).flat().filter((f) => !fs.existsSync(path.join(fontDir, f)));
  checks.push(missingFonts.length === 0
    ? { id: "fonts", ok: true, value: `${Object.values(BUNDLED_FONTS).flat().length} bundled files` }
    : { id: "fonts", ok: false, value: `missing: ${missingFonts.join(", ")}`, hint: "restore assets/fonts from git (git checkout -- assets/fonts)" });

  const sfx = path.join(REPO_ROOT, "assets", "sfx", "chime-complete.wav");
  checks.push(fs.existsSync(sfx)
    ? { id: "audio_assets", ok: true, value: "generated" }
    : { id: "audio_assets", ok: false, value: "assets/sfx not generated", hint: "run `npm run setup-audio`" });

  const studio = studioDir();
  let writable = false;
  try {
    fs.accessSync(studio, fs.constants.W_OK);
    writable = fs.statSync(studio).isDirectory();
  } catch {
    writable = false;
  }
  checks.push(writable
    ? { id: "studio", ok: true, value: studio }
    : { id: "studio", ok: false, value: `${studio} missing or not writable`, hint: `create it (mkdir -p "${studio}") or set MF_STUDIO` });

  return { ok: checks.every((c) => c.ok), studio, checks };
}
