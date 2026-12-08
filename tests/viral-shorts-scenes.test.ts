import { describe, expect, it } from "vitest";
import { RenderConfigSchema } from "../src/core/config.js";
import { findBestSeed } from "../src/core/finder.js";
import { SeededRNG } from "../src/core/rng.js";
import { createScene } from "../src/scenes/index.js";

const VIRAL_SHORTS_SCENES = [
  "prism-spiral",
  "orb-survivor",
  "exponential-boss",
  "swarm-race",
] as const;

describe("Luminous Kinetic Atelier — 4 Viral Shorts Scenes", () => {
  for (const id of VIRAL_SHORTS_SCENES) {
    it(
      `scene '${id}' completes honestly in 9:16 within 17-28s`,
      async () => {
        const cfg = RenderConfigSchema.parse({
          width: 1080,
          height: 1920,
          fps: 60,
          maxDurationSec: 30,
          seed: 42,
        });
        const res = await findBestSeed(() => createScene(id), cfg, {
          candidateCount: 5,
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
      { timeout: 120000 }
    );
  }

  it("swarm-race underdog (1 Orb ×10) wins at the last moment", async () => {
    const cfg = RenderConfigSchema.parse({ width: 1080, height: 1920, fps: 60, maxDurationSec: 30, seed: 42 });
    const scene = createScene("swarm-race");
    await scene.setup({
      config: cfg,
      rng: new SeededRNG(42),
      viewWidth: 1080,
      viewHeight: 1920,
      emitAudio: () => {},
    });
    const dt = 1 / 120;
    let t = 0;
    while (t < 30 && !scene.getSnapshot().isComplete) {
      t += dt;
      scene.step(dt, t);
    }
    const snap = scene.getSnapshot();
    console.log(`[swarm-race] finished at t=${t.toFixed(2)}s -> ${snap.metricLabel}`);
    expect(snap.isComplete).toBe(true);
    expect(snap.metricLabel).toContain("1 ORB (×10) WINS");
  });
});
