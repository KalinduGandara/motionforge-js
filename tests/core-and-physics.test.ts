import { describe, expect, it } from "vitest";
import { FixedClock } from "../src/core/clock.js";
import { SeededRNG } from "../src/core/rng.js";
import { computeCircleAreaDensity, evaluateContainerFill } from "../src/physics/packing.js";
import { RapierWorld } from "../src/physics/rapier-world.js";

describe("Core & Physics Determinism", () => {
  it("FixedClock schedules exact 60 FPS frames at 240 Hz without drift", () => {
    const clock = new FixedClock(240, 60);
    let frames = 0;
    for (let i = 0; i < 240; i++) {
      if (clock.isFrameDue()) {
        clock.consumeFrame();
        frames += 1;
      }
      clock.advanceTick();
    }
    expect(frames).toBe(60);
    expect(clock.time).toBe(1.0);
  });

  it("SeededRNG produces identical deterministic sequences", () => {
    const a = new SeededRNG(42);
    const b = new SeededRNG(42);
    const seqA = Array.from({ length: 10 }, () => a.next());
    const seqB = Array.from({ length: 10 }, () => b.next());
    expect(seqA).toEqual(seqB);
  });

  it("RapierWorld deterministic compat produces bit-identical positions across runs", async () => {
    const run = async (): Promise<Array<{ x: number; y: number }>> => {
      const w = await RapierWorld.create(0, 980);
      w.addCircularRing(0, 0, 360, 72);
      const b1 = w.addBall({ x: -30, y: -120, vx: 90, vy: 20, radius: 28 });
      const b2 = w.addBall({ x: 35, y: -80, vx: -60, vy: 10, radius: 22 });
      for (let i = 0; i < 240; i++) {
        w.step(1 / 240);
      }
      const res = [w.getBallPos(b1), w.getBallPos(b2)];
      w.free();
      return res;
    };
    const r1 = await run();
    const r2 = await run();
    expect(r1).toEqual(r2);
  });

  it("PackingAnalyzer rejects 45%-full arenas and accepts genuinely packed >=70% arenas", () => {
    const arenaR = 100;
    const arenaArea = Math.PI * arenaR * arenaR;

    // 45% area density sitting only at bottom half -> MUST NOT say FULL
    const halfPacked = Array.from({ length: 45 }, (_, idx) => ({
      x: (idx % 9) * 18 - 72,
      y: 25 + Math.floor(idx / 9) * 14,
      radius: 10,
    }));
    const lowStats = evaluateContainerFill(halfPacked, {
      arenaAreaPx2: arenaArea,
      bottomY: 100,
      targetTopY: -80,
    });
    expect(lowStats.areaDensity).toBeLessThan(0.5);
    expect(lowStats.isTrulyFull).toBe(false);

    // >=72% area density reaching near top rim -> genuinely FULL
    const fullPacked = Array.from({ length: 74 }, (_, idx) => ({
      x: (idx % 9) * 18 - 72,
      y: -74 + Math.floor(idx / 9) * 20,
      radius: 10,
    }));
    const fullEta = computeCircleAreaDensity(fullPacked, arenaArea);
    expect(fullEta).toBeGreaterThanOrEqual(0.72);

    const fullStats = evaluateContainerFill(fullPacked, {
      arenaAreaPx2: arenaArea,
      bottomY: 100,
      targetTopY: -80,
    });
    expect(fullStats.isTrulyFull).toBe(true);
    expect(fullStats.fillRatio).toBe(1.0);
  });
});
