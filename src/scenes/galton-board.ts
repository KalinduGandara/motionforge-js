import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import { RapierWorld, type BallBody } from "../physics/rapier-world.js";
import {
  drawGlossySphere,
  drawStudioBackdrop,
  hslToRgb,
  rgba,
} from "../render/shaders-2d.js";

function binomialPmf(n: number, k: number): number {
  let c = 1;
  for (let i = 1; i <= k; i++) c = (c * (n - k + i)) / i;
  return c / 2 ** n;
}

/**
 * Galton Board Builds the Bell Curve:
 * Balls rain through a triangle of pegs, bounce left or right at random and stack up
 * in 13 bins until the pile traces a bell curve.
 */
export class GaltonBoardScene implements MotionScene {
  readonly id = "galton-board";
  readonly title = "Galton Board Builds the Bell Curve";
  readonly defaultHook = "Will **220** balls form a perfect bell curve?";
  readonly accentColor = "#818CF8";
  readonly defaultAudio = {
    mode: "stem-slice" as const,
    midiTrack: "fur-elise",
    instrument: "wooden-marimba" as const,
    foleyKit: "glass-marble" as const,
  };

  private ctx!: SceneContext;
  private world!: RapierWorld;
  private total = 220;
  private spawned = 0;
  private spawnInterval = 0.075;
  private spawnTimer = 0;
  private ballR = 6.2;
  private pegR = 6.5;
  private rows = 12;
  private spacing = 48;
  private pegTopY = -300;
  private rowGap = 34;
  private binTop = 105;
  private floorY = 400;
  private halfWidth = 0;
  private pegs: Array<{ x: number; y: number }> = [];
  private inBins = 0;
  private settleTime = 0;
  private lastFoley = -1;
  private lastMelody = -1;
  private complete = false;
  private flash = 0;
  private tickCounter = 0;
  private handleToBall = new Map<number, BallBody>();

  async setup(ctx: SceneContext): Promise<void> {
    this.ctx = ctx;
    this.total = Number(ctx.config.sceneParams.balls ?? 220);
    this.spawnInterval = Number(ctx.config.sceneParams.spawnInterval ?? 0.075);
    this.world = await RapierWorld.create(0, 980);
    this.halfWidth = 6.5 * this.spacing;

    // Side walls + floor
    this.world.addSegmentWall(-this.halfWidth, -420, -this.halfWidth, this.floorY + 4, 8, 0.3, 0.05);
    this.world.addSegmentWall(this.halfWidth, -420, this.halfWidth, this.floorY + 4, 8, 0.3, 0.05);
    this.world.addSegmentWall(-this.halfWidth, this.floorY + 4, this.halfWidth, this.floorY + 4, 8, 0.2, 0.2);

    // Funnel guiding balls cleanly onto the center top peg
    this.world.addSegmentWall(-130, -404, -14, -336, 8, 0.2, 0.04);
    this.world.addSegmentWall(130, -404, 14, -336, 8, 0.2, 0.04);

    // Full-width staggered peg grid (so balls cannot escape around the sides)
    for (let i = 0; i < this.rows; i++) {
      const y = this.pegTopY + i * this.rowGap;
      if (i % 2 === 0) {
        for (let k = -6; k <= 6; k++) {
          const x = k * this.spacing;
          this.pegs.push({ x, y });
          this.world.addStaticCircle(x, y, this.pegR, 0.15, 0.05);
        }
      } else {
        for (let k = -6; k <= 5; k++) {
          const x = (k + 0.5) * this.spacing;
          this.pegs.push({ x, y });
          this.world.addStaticCircle(x, y, this.pegR, 0.15, 0.05);
        }
      }
    }

    // 14 bin dividers -> 13 bins
    for (let k = 0; k <= 13; k++) {
      const x = (k - 6.5) * this.spacing;
      if (k === 0 || k === 13) continue; // side walls cover the ends
      this.world.addSegmentWall(x, this.binTop, x, this.floorY, 3, 0.3, 0.04);
    }
  }

  private spawnBall(simTime: number): void {
    const b = this.world.addBall({
      x: this.ctx.rng.range(-4, 4),
      y: -386,
      vx: this.ctx.rng.range(-8, 8),
      vy: 20,
      radius: this.ballR,
      restitution: 0.22,
      friction: 0.03,
      linearDamping: 0.12,
      userData: { hueSeed: this.ctx.rng.next() },
    });
    this.handleToBall.set(b.collider.handle, b);
    void simTime;
  }

  step(dt: number, simTime: number): void {
    this.flash = Math.max(0, this.flash - dt * 3);
    if (this.complete) return;
    this.tickCounter += 1;

    this.spawnTimer += dt;
    while (this.spawned < this.total && this.spawnTimer >= this.spawnInterval) {
      this.spawnTimer -= this.spawnInterval;
      this.spawnBall(simTime);
      this.spawned += 1;
    }

    const pairs = this.world.step(dt);
    // Gentle horizontal drag in the peg field so each row is a local 50/50 split instead of wall-to-wall ricochet
    const dragX = Math.max(0, 1 - 6.5 * dt);
    for (const b of this.world.allBalls()) {
      const pos = this.world.getBallPos(b);
      if (pos.y > -330 && pos.y < this.binTop) {
        const v = this.world.getBallVel(b);
        if (Math.abs(v.vx) > 22) {
          this.world.setBallVel(b, v.vx * dragX, v.vy);
        }
      }
    }
    for (const p of pairs) {
      if (!p.started) continue;
      const aWall = this.world.isWallHandle(p.handleA);
      const bWall = this.world.isWallHandle(p.handleB);
      if (aWall === bWall) continue;
      const ball = this.handleToBall.get(aWall ? p.handleB : p.handleA);
      const x = ball ? this.world.getBallPos(ball).x : 0;
      const pan = Math.max(-0.8, Math.min(0.8, x / 300));
      if (simTime - this.lastFoley >= 0.04) {
        this.lastFoley = simTime;
        this.ctx.emitAudio({ timeSec: simTime, kind: "foley", kit: "glass-marble", velocity: 0.4, pan });
      }
      if (simTime - this.lastMelody >= 0.11) {
        this.lastMelody = simTime;
        this.ctx.emitAudio({ timeSec: simTime, kind: "melody", velocity: 0.6, pan });
      }
    }

    if (this.tickCounter % 6 === 0) {
      const balls = this.world.allBalls();
      let inBins = 0;
      let moving = 0;
      for (const b of balls) {
        const pos = this.world.getBallPos(b);
        const v = this.world.getBallVel(b);
        const spd = Math.hypot(v.vx, v.vy);
        if (pos.y > this.binTop + 6) {
          inBins += 1;
        } else if (spd < 12) {
          // Nudge any ball balancing dead-center on a peg or divider tip
          this.world.setBallVel(b, (this.ctx.rng.next() < 0.5 ? -1 : 1) * 35, 25);
        }
        if (spd > 28) moving += 1;
      }
      this.inBins = inBins;
      const spawnEndSec = this.total * this.spawnInterval;
      if (
        this.spawned >= this.total &&
        ((inBins === this.total && moving === 0) || (inBins === this.total && simTime >= spawnEndSec + 4.0))
      ) {
        this.settleTime += 6 * dt;
        if (this.settleTime >= 0.45 || simTime >= spawnEndSec + 4.0) {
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
    drawStudioBackdrop(gfx, this.accentColor, this.complete ? 1 : this.flash * 0.4);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;

    // Container
    ctx.save();
    ctx.shadowColor = this.accentColor;
    ctx.shadowBlur = 16;
    ctx.strokeStyle = this.complete ? "#FFE066" : "#EDF3FF";
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(-this.halfWidth, -404);
    ctx.lineTo(-this.halfWidth, this.floorY + 4);
    ctx.lineTo(this.halfWidth, this.floorY + 4);
    ctx.lineTo(this.halfWidth, -404);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-130, -404);
    ctx.lineTo(-14, -336);
    ctx.moveTo(130, -404);
    ctx.lineTo(14, -336);
    ctx.stroke();
    ctx.restore();

    // Bin dividers
    ctx.save();
    ctx.strokeStyle = "rgba(225,238,255,0.55)";
    ctx.lineWidth = 3;
    for (let k = 1; k <= 12; k++) {
      const x = (k - 6.5) * this.spacing;
      ctx.beginPath();
      ctx.moveTo(x, this.binTop);
      ctx.lineTo(x, this.floorY);
      ctx.stroke();
    }
    ctx.restore();

    // Ideal bell-curve overlay (dashed)
    ctx.save();
    ctx.setLineDash([10, 9]);
    ctx.strokeStyle = rgba({ r: 255, g: 224, b: 102 }, 0.65);
    ctx.lineWidth = 3;
    ctx.beginPath();
    const ballArea = Math.PI * this.ballR * this.ballR;
    for (let k = 0; k < 13; k++) {
      const p = binomialPmf(12, k);
      const h = Math.min(this.floorY - this.binTop, (this.total * p * ballArea) / 0.78 / this.spacing);
      const x = (k - 6) * this.spacing;
      const y = this.floorY - h;
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();

    // Pegs
    ctx.save();
    ctx.fillStyle = "#DCE8FF";
    ctx.shadowColor = this.accentColor;
    ctx.shadowBlur = 8;
    for (const p of this.pegs) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, this.pegR * 0.88, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Balls
    for (const b of this.world.allBalls()) {
      const pos = this.world.getBallPos(b);
      const hue = (0.62 + (pos.x / (this.halfWidth * 2)) * 0.55 + 1) % 1;
      drawGlossySphere(ctx, pos.x, pos.y, this.ballR, hslToRgb(hue, 0.88, 0.6), { glow: false });
    }
  }

  getSnapshot(): SceneSnapshot {
    const fill = this.complete ? 1 : Math.min(0.99, this.inBins / this.total);
    const pct = Math.round(fill * 100);
    return {
      fillRatio: fill,
      count: this.inBins,
      metricLabel: `${this.inBins} / ${this.total} BALLS · ${pct}% LANDED`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }

  dispose(): void {
    this.world?.free();
  }
}
