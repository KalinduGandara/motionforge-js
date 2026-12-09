import { describe, expect, it } from "vitest";
import { RenderConfigSchema } from "../src/core/config.js";
import { findBestSeed } from "../src/core/finder.js";
import { createScene, listScenes } from "../src/scenes/index.js";

const NEW_SCENE_IDS = [
  "growing-ball",
  "pendulum-wave",
  "galton-board",
  "escape-rings",
  "polygon-evolution",
  "chaos-pendulums",
  "spirograph-bloom",
  "hourglass-pour",
] as const;

describe("New Kinetic Loops Vol. 2 Scenes", () => {
  it("registers every Vol. 2 scene", () => {
    expect(listScenes().map(scene => scene.id)).toEqual(expect.arrayContaining([...NEW_SCENE_IDS]));
  });

  for (const id of NEW_SCENE_IDS) {
    it(
      `scene '${id}' completes honestly within 17-28s`,
      async () => {
        const cfg = RenderConfigSchema.parse({
          width: 1920,
          height: 1080,
          fps: 60,
          maxDurationSec: 30,
          seed: 42,
        });
        const res = await findBestSeed(() => createScene(id), cfg, {
          candidateCount: 6,
          targetMinSec: 17,
          targetMaxSec: 28,
        });
        console.log(
          `[finder:${id}] seed=${res.best.seed} completed=${res.best.completed} fill=${res.best.peakFillRatio} dur=${res.best.durationSec}s`
        );
        expect(res.best.completed).toBe(true);
        expect(res.best.peakFillRatio).toBe(1);
        expect(res.best.durationSec).toBeGreaterThanOrEqual(17);
        expect(res.best.durationSec).toBeLessThanOrEqual(28);
      },
      { timeout: 240000 }
    );
  }
});
