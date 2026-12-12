import { describe, expect, it } from "vitest";
import { Registry, registry } from "../src/scene/registry.js";
import { SCENE_REGISTRY, createScene } from "../src/scenes/index.js";
import { SCENE_PARAM_SCHEMAS } from "../src/scenes/params.js";

describe("scene registry (P-3)", () => {
  // Acceptance: registering the same id twice is a framework bug and throws.
  it("duplicate id throws", () => {
    const r = new Registry();
    const plugin = { id: "x", create: () => createScene("gate-drop") };
    r.register("scene", "x", plugin);
    expect(() => r.register("scene", "x", plugin)).toThrow(/registered twice/);
  });

  // Acceptance: every existing scene is wrapped (24 today), and the 5 SCE-1 scenes keep their param schema.
  it("lists all scenes, with params where they exist", () => {
    expect(registry.ids("scene").sort()).toEqual(Object.keys(SCENE_REGISTRY).sort());
    expect(registry.ids("scene")).toHaveLength(24);
    for (const id of Object.keys(SCENE_PARAM_SCHEMAS)) expect(registry.get("scene", id)?.params).toBeDefined();
  });

  // An unknown id is a user error with a code and a hint, not a plain Error.
  it("unknown scene gives E_SCENE_UNKNOWN", () => {
    expect(() => createScene("no-such-scene")).toThrow(expect.objectContaining({ code: "E_SCENE_UNKNOWN" }));
  });
});
