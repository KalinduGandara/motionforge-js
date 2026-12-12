import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { createScene } from "../src/scenes/index.js";
import {
  SceneParamError,
  loadSceneSpecFile,
  parseSetArgs,
  resolveSceneParams,
} from "../src/scenes/params.js";

/** Runs fn and returns the SceneParamError code it throws (fails if it does not throw one). */
function errorCode(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(SceneParamError);
    return (e as SceneParamError).code;
  }
  throw new Error("expected a SceneParamError");
}

describe("scene params (SCE-1)", () => {
  // Acceptance: `--set rings=10` works. The value must arrive as a number, with the other defaults filled.
  it("parses --set values to typed params and fills defaults", () => {
    const params = resolveSceneParams("escape-rings", parseSetArgs(["rings=10"]));
    expect(params).toEqual({ rings: 10, gapRad: 1.5, ballSpeed: 760 });
    expect(resolveSceneParams("exponential-boss", parseSetArgs(["hp=billion"])).hp).toBe("billion");
  });

  // Acceptance: a bad key gives a clear error. Each bad input has its own code; an unknown key lists the valid keys.
  it("rejects bad input with an error code and a hint", () => {
    expect(errorCode(() => parseSetArgs(["rings"]))).toBe("E_SET_SYNTAX");
    expect(errorCode(() => resolveSceneParams("escape-rings", { ring: 10 }))).toBe("E_SCENE_PARAM_UNKNOWN");
    expect(errorCode(() => resolveSceneParams("escape-rings", { rings: 99 }))).toBe("E_SCENE_PARAM_INVALID");
    expect(errorCode(() => resolveSceneParams("escape-rings", { rings: "ten" }))).toBe("E_SCENE_PARAM_INVALID");
    expect(errorCode(() => resolveSceneParams("pi-blocks", { x: 1 }))).toBe("E_SCENE_NO_PARAMS");
    try {
      resolveSceneParams("escape-rings", { ring: 10 });
    } catch (e) {
      expect((e as SceneParamError).hint).toContain("rings (int 3-15, default 12)");
    }
  });

  // Live-edit rule: no params must give the live Short. Title and hook are what HyperFrames shows, so they must not change.
  it("keeps the live titles and hooks when no params are given", () => {
    const live: Record<string, [string, string]> = {
      "escape-rings": ["Escape 12 Spinning Rings", "Can one ball escape **ALL 12** rings?"],
      "block-race": ["Doubling vs Twenty", "Can doubling catch 20?"],
      "exponential-boss": ["2ⁿ vs. Shrinking Trillion", "Can **2ⁿ** shatter a shrinking **TRILLION**?"],
      "gate-drop": ["Gate Drop", "Can 1 ball pass **25 gates** in 25 seconds?"],
      "orb-survivor": ["Last Orb Standing", "Pick a number **1–36** — who survives last?"],
    };
    for (const [id, [title, hook]] of Object.entries(live)) {
      const s = createScene(id);
      expect([s.title, s.defaultHook]).toEqual([title, hook]);
    }
  });

  // Params must reach the on-screen text before setup (the CLI reads title and hook before rendering).
  it("puts params into titles and hooks", () => {
    expect(createScene("escape-rings", { rings: 10 }).defaultHook).toBe("Can one ball escape **ALL 10** rings?");
    expect(createScene("block-race", { rival: 40 }).title).toBe("Doubling vs 40");
    expect(createScene("exponential-boss", { hp: "billion" }).title).toBe("2ⁿ vs. Shrinking Billion");
    expect(createScene("gate-drop", { gates: 20, limitSec: 20 }).defaultHook).toBe("Can 1 ball pass **20 gates** in 20 seconds?");
    expect(createScene("orb-survivor", { orbs: 20 }).defaultHook).toBe("Pick a number **1–20** — who survives last?");
  });

  // Every file in specs/ must stay loadable, so the weekly Shorts never fail on a stale spec.
  it("loads every spec in specs/", () => {
    const dir = path.resolve("specs");
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const spec = loadSceneSpecFile(path.join(dir, f));
      expect(() => resolveSceneParams(spec.scene, spec.params)).not.toThrow();
    }
  });
});
