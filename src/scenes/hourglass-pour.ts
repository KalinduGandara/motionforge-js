import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import { RapierWorld } from "../physics/rapier-world.js";
import {
  drawGlossySphere,
  drawStudioBackdrop,
  hslToRgb,
  rgba,
} from "../render/shaders-2d.js";

interface GrainMeta {
  hue: number;
  crossed: boolean;
}

/**
 * Every Grain Through the Hourglass:
 * 260 glowing amber-to-rose grains pack the upper bulb of a sculpted glass hourglass
 * and pour steadily through the narrow neck until every single grain settles below.
 */
export class HourglassPourScene implements MotionScene {
  readonly id = "hourglass-pour";
  readonly title = "Every Grain Through the Hourglass";
  readonly defaultHook = "Will **EVERY** grain make it through?";
  readonly accentColor = "#FBBF24";
  readonly defaultAudio = {
    mode: "stem-slice" as const,
    midiTrack: "mountain-king",
    instrument: "wooden-marimba" as const,
    foleyKit: "soft-thud" as const,
  };

  private ctx!: SceneContext;
  private world!: RapierWorld;
  private totalGrains = 300;
  private grainR = 7.5;
  private halfH = 400;
  private bulbHalf = 230;
  private neckHalf = 25;
  private outlineSteps = 14;
  private leftPts: Array<{ x: number; y: number }> = [];
  private rightPts: Array<{ x: number; y: number }> = [];
  private inBottom = 0;
  private lastCrossTime = 0;
  private settleTime = 0;
  private lastFoley = -1;
  private lastMelody = -1;
  private tickCounter = 0;
  private complete = false;
  private flash = 0;

  private halfWidthAt(y: number): number {
    const u = Math.min(1, Math.abs(y) / this.halfH);
    return this.neckHalf + (this.bulbHalf - this.neckHalf) * Math.pow(Math.sin((Math.PI / 2) * u), 0.8);
  }

  async setup(ctx: SceneContext): Promise<void> {
    this.ctx = ctx;
    this.totalGrains = Number(ctx.config.sceneParams.grains ?? 300);
    this.neckHalf = Number(ctx.config.sceneParams.neckHalf ?? 25);
    this.world = await RapierWorld.create(0, 620);

    // Build smooth hourglass polyline from y = -halfH to +halfH
    const totalPts = this.outlineSteps * 2;
    this.leftPts = [];
    this.rightPts = [];
    for (let i = 0; i <= totalPts; i++) {
      const y = -this.halfH + (2 * this.halfH * i) / totalPts;
      const hw = this.halfWidthAt(y);
      this.leftPts.push({ x: -hw, y });
      this.rightPts.push({ x: hw, y });
    }

    for (let i = 0; i < totalPts; i++) {
      const l0 = this.leftPts[i]!;
      const l1 = this.leftPts[i + 1]!;
      this.world.addSegmentWall(l0.x, l0.y, l1.x, l1.y, 8, 0.18, 0.04);
      const r0 = this.rightPts[i]!;
      const r1 = this.rightPts[i + 1]!;
      this.world.addSegmentWall(r0.x, r0.y, r1.x, r1.y, 8, 0.18, 0.04);
    }

    // Top cap and bottom floor
    this.world.addSegmentWall(-this.bulbHalf, -this.halfH, this.bulbHalf, -this.halfH, 10, 0.2, 0.1);
    this.world.addSegmentWall(-this.bulbHalf, this.halfH, this.bulbHalf, this.halfH, 10, 0.2, 0.15);

    // Hex-pack grains in the top bulb
    const r = this.grainR;
    const dx = r * 2.08;
    const dy = r * 1.82;
    let placed = 0;
    let row = 0;
    for (let y = -48; y >= -this.halfH + r + 10 && placed < this.totalGrains; y -= dy) {
      const hw = this.halfWidthAt(y) - r - 8;
      if (hw < r) continue;
      const xOff = (row % 2) * (dx * 0.5);
      for (let x = -hw + xOff; x <= hw && placed < this.totalGrains; x += dx) {
        const jx = ctx.rng.range(-1.5, 1.5);
        const jy = ctx.rng.range(-1.5, 1.5);
        const px = Math.max(-hw, Math.min(hw, x + jx));
        const py = y + jy;
        const heightFrac = Math.max(0, Math.min(1, (-py - 40) / (this.halfH - 60)));
        // Amber (0.11) -> Rose (0.95 via wrap)
        const hue = (0.12 - heightFrac * 0.18 + 1) % 1;
        this.world.addBall({
          x: px,
          y: py,
          vx: ctx.rng.range(-8, 8),
          vy: 0,
          radius: r,
          restitution: 0.18,
          friction: 0.04,
          linearDamping: 0.06,
          userData: { hue, crossed: false } satisfies GrainMeta,
        });
        placed += 1;
      }
      row += 1;
    }
    this.totalGrains = placed;
  }

  step(dt: number, simTime: number): void {
    this.flash = Math.max(0, this.flash - dt * 3);
    if (this.complete) return;
    this.tickCounter += 1;

    this.world.step(dt);

    const balls = this.world.allBalls();
    let inBot = 0;
    let moving = 0;
    let crossedNow = false;

    for (const b of balls) {
      const pos = this.world.getBallPos(b);
      const meta = b.userData as GrainMeta;
      if (pos.y > 12) {
        inBot += 1;
        if (!meta.crossed) {
          meta.crossed = true;
          crossedNow = true;
          this.lastCrossTime = simTime;
          const pan = Math.max(-0.6, Math.min(0.6, pos.x / 180));
          if (simTime - this.lastFoley >= 0.06) {
            this.lastFoley = simTime;
            this.ctx.emitAudio({ timeSec: simTime, kind: "foley", kit: "soft-thud", velocity: 0.42, pan });
          }
          if (simTime - this.lastMelody >= 0.1) {
            this.lastMelody = simTime;
            this.ctx.emitAudio({ timeSec: simTime, kind: "melody", velocity: 0.64, pan });
          }
        }
      }
      if (this.tickCounter % 6 === 0) {
        const v = this.world.getBallVel(b);
        if (Math.hypot(v.vx, v.vy) > 30) moving += 1;
      }
    }

    this.inBottom = inBot;

    // Anti-jam: if no grain crossed the neck in the last 0.7s while grains remain above, nudge near neck
    if (!crossedNow && inBot < this.totalGrains && simTime - this.lastCrossTime >= 0.7) {
      this.lastCrossTime = simTime - 0.35;
      for (const b of balls) {
        const pos = this.world.getBallPos(b);
        if (pos.y <= 15 && Math.hypot(pos.x, pos.y) < 85) {
          this.world.setBallVel(
            b,
            this.ctx.rng.range(-70, 70),
            this.ctx.rng.range(40, 120)
          );
        }
      }
    }

    if (this.tickCounter % 6 === 0) {
      if (inBot >= this.totalGrains && moving === 0) {
        this.settleTime += 6 * dt;
        if (this.settleTime >= 0.4) {
          this.complete = true;
          this.flash = 1;
          this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.95, pan: 0 });
        }
      } else {
        this.settleTime = 0;
      }
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    drawStudioBackdrop(gfx, this.accentColor, this.complete ? 1 : this.flash * 0.45);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;

    // Subtle glass interior tint
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(this.leftPts[0]!.x, this.leftPts[0]!.y);
    for (let i = 1; i < this.leftPts.length; i++) ctx.lineTo(this.leftPts[i]!.x, this.leftPts[i]!.y);
    for (let i = this.rightPts.length - 1; i >= 0; i--) ctx.lineTo(this.rightPts[i]!.x, this.rightPts[i]!.y);
    ctx.closePath();
    ctx.fillStyle = "rgba(255, 245, 225, 0.035)";
    ctx.fill();
    ctx.restore();

    // Grains (no per-ball glow for 60fps performance)
    for (const b of this.world.allBalls()) {
      const pos = this.world.getBallPos(b);
      const meta = b.userData as GrainMeta;
      drawGlossySphere(ctx, pos.x, pos.y, this.grainR, hslToRgb(meta.hue, 0.9, 0.58), { glow: false });
    }

    // Luminous sculpted glass walls
    ctx.save();
    ctx.shadowColor = this.complete ? "#FFD60A" : this.accentColor;
    ctx.shadowBlur = this.complete ? 28 : 16;
    ctx.strokeStyle = this.complete ? "#FFE066" : "#EDF3FF";
    ctx.lineWidth = 6;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    ctx.beginPath();
    ctx.moveTo(this.leftPts[0]!.x, this.leftPts[0]!.y);
    for (let i = 1; i < this.leftPts.length; i++) ctx.lineTo(this.leftPts[i]!.x, this.leftPts[i]!.y);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(this.rightPts[0]!.x, this.rightPts[0]!.y);
    for (let i = 1; i < this.rightPts.length; i++) ctx.lineTo(this.rightPts[i]!.x, this.rightPts[i]!.y);
    ctx.stroke();

    // Top and bottom brass/ivory frame bars
    ctx.strokeStyle = rgba({ r: 251, g: 191, b: 36 }, 0.92);
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.moveTo(-this.bulbHalf - 16, -this.halfH);
    ctx.lineTo(this.bulbHalf + 16, -this.halfH);
    ctx.moveTo(-this.bulbHalf - 16, this.halfH);
    ctx.lineTo(this.bulbHalf + 16, this.halfH);
    ctx.stroke();
    ctx.restore();
  }

  getSnapshot(): SceneSnapshot {
    const fill = this.complete ? 1 : Math.min(0.99, this.inBottom / Math.max(1, this.totalGrains));
    const pct = Math.round(fill * 100);
    return {
      fillRatio: fill,
      count: this.inBottom,
      metricLabel: `${this.inBottom} / ${this.totalGrains} GRAINS · ${pct}% THROUGH`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }

  dispose(): void {
    this.world?.free();
  }
}
