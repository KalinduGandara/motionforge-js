import type { SceneContext, SceneSnapshot, MotionScene } from "./types.js";
import { evaluateContainerFill } from "../physics/packing.js";
import { RapierWorld, type BallBody } from "../physics/rapier-world.js";
import {
  drawGlossySphere,
  drawLuminousRing,
  drawStudioBackdrop,
  hslToRgb,
  rgba,
} from "../render/shaders-2d.js";

interface SliceBallMeta {
  hue: number;
  cooldown: number;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  hue: number;
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): { distSq: number; s: number } {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy || 1;
  const s = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / lenSq));
  const dx = px - (ax + s * vx);
  const dy = py - (ay + s * vy);
  return { distSq: dx * dx + dy * dy, s };
}

/**
 * Katana Ball Slicer (Top-Mounted Pendulum Katana + Rapier2D):
 * A glowing katana mounted at the top of the circular arena swings continuously like a pendulum.
 * Every ball it touches doubles cleanly into two smaller spheres until the ring truly packs full.
 */
export class KatanaSlicerScene implements MotionScene {
  readonly id = "katana-slicer";
  readonly title = "Katana Doubles Every Ball";
  readonly defaultHook = "Every slice **DOUBLES** the ball until full";
  readonly accentColor = "#FF4D6D";
  readonly defaultAudio = {
    mode: "stem-slice" as const,
    midiTrack: "mountain-king",
    instrument: "wooden-marimba" as const,
    foleyKit: "wood-knock" as const,
  };

  private ctx!: SceneContext;
  private world!: RapierWorld;
  private ringRadius = 370;
  private maxBalls = 450;
  private swingAmp = 0.92;
  private swingPhase = 0.35;
  private currentTheta = 0;
  private bladeLen = 636;
  private trailAngles: number[] = [];
  private slashFlash = 0;
  private sparks: Spark[] = [];
  private fillStats = { areaDensity: 0, fillRatio: 0, heightRatio: 0, isTrulyFull: false };
  private climaxReached = false;
  private lastSliceFoley = -1;
  private lastSliceMelody = -1;
  private lastImpactAudio = -1;
  private tickCounter = 0;
  private ballLookup = new Map<number, BallBody>();

  async setup(ctx: SceneContext): Promise<void> {
    this.ctx = ctx;
    this.ringRadius = Number(ctx.config.sceneParams.ringRadius ?? 370);
    this.maxBalls = Number(ctx.config.sceneParams.maxBalls ?? 450);
    this.bladeLen = this.ringRadius * 1.72;
    this.swingPhase = 0.4 + ctx.rng.range(-0.15, 0.15);
    this.currentTheta = this.swingAmp * Math.sin(this.swingPhase);
    this.trailAngles = [this.currentTheta];

    this.world = await RapierWorld.create(0, 820);
    this.world.addCircularRing(0, 0, this.ringRadius, 64, 16, 0.78, 0.06);

    const starter = this.world.addBall({
      x: -115,
      y: -85,
      vx: ctx.rng.range(165, 225),
      vy: -30,
      radius: 42,
      restitution: 0.85,
      friction: 0.06,
      userData: { hue: 0.08, cooldown: 0.1 } satisfies SliceBallMeta,
    });
    this.ballLookup.set(starter.collider.handle, starter);
  }

  private bladeEndpoints(theta: number): { ax: number; ay: number; bx: number; by: number } {
    const ax = 0;
    const ay = -this.ringRadius;
    const bx = ax + Math.sin(theta) * this.bladeLen;
    const by = ay + Math.cos(theta) * this.bladeLen;
    return { ax, ay, bx, by };
  }

  private doubleBall(b: BallBody, nx: number, ny: number, simTime: number): void {
    const meta = b.userData as SliceBallMeta;
    const pos = this.world.getBallPos(b);
    const vel = this.world.getBallVel(b);
    const childR = Math.max(18.5, b.radius * 0.91);
    const kick = 195;
    const hueA = (meta.hue + 0.05) % 1;
    const hueB = (meta.hue + 0.43) % 1;

    this.world.resizeBall(b, childR);
    this.ballLookup.set(b.collider.handle, b);
    meta.hue = hueA;
    meta.cooldown = 0.72;

    const offset = Math.min(childR * 0.72, 16);
    const limit = this.ringRadius - childR - 8;
    const pAx = Math.max(-limit, Math.min(limit, pos.x + nx * offset));
    const pAy = Math.max(-limit, Math.min(limit, pos.y + ny * offset));
    const pBx = Math.max(-limit, Math.min(limit, pos.x - nx * offset));
    const pBy = Math.max(-limit, Math.min(limit, pos.y - ny * offset));

    this.world.setBallPos(b, pAx, pAy);
    this.world.setBallVel(b, vel.vx * 0.7 + nx * kick, vel.vy * 0.65 + ny * kick - 135);

    const child = this.world.addBall({
      x: pBx,
      y: pBy,
      vx: vel.vx * 0.7 - nx * kick,
      vy: vel.vy * 0.65 - ny * kick - 135,
      radius: childR,
      restitution: 0.78,
      friction: 0.06,
      userData: { hue: hueB, cooldown: 0.72 } satisfies SliceBallMeta,
    });
    this.ballLookup.set(child.collider.handle, child);

    this.slashFlash = Math.min(1.0, this.slashFlash + 0.55);

    if (this.sparks.length < 240) {
      for (let k = 0; k < 5; k++) {
        const ang = this.ctx.rng.range(0, Math.PI * 2);
        const spd = this.ctx.rng.range(130, 390);
        const life = this.ctx.rng.range(0.18, 0.42);
        this.sparks.push({
          x: pos.x,
          y: pos.y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          life,
          maxLife: life,
          hue: hueA,
        });
      }
    }

    const pan = Math.max(-0.8, Math.min(0.8, pos.x / this.ringRadius));
    if (simTime - this.lastSliceFoley >= 0.07) {
      this.lastSliceFoley = simTime;
      this.ctx.emitAudio({
        timeSec: simTime,
        kind: "foley",
        kit: "wood-knock",
        velocity: 0.72,
        pan,
      });
    }
    if (simTime - this.lastSliceMelody >= 0.09) {
      this.lastSliceMelody = simTime;
      this.ctx.emitAudio({
        timeSec: simTime,
        kind: "melody",
        velocity: 0.74,
        pan,
      });
    }
  }

  step(dt: number, simTime: number): void {
    this.slashFlash = Math.max(0, this.slashFlash - dt * 3.8);

    // Smooth continuous pendulum swing anchored at the top rim (0, -ringRadius)
    const omega = 2.35 + Math.min(0.45, this.fillStats.fillRatio * 0.45);
    this.swingPhase += omega * dt;
    this.currentTheta = this.swingAmp * Math.sin(this.swingPhase);

    this.tickCounter += 1;
    if (this.tickCounter % 2 === 0) {
      this.trailAngles.push(this.currentTheta);
      if (this.trailAngles.length > 9) {
        this.trailAngles.shift();
      }
    }

    const balls = this.world.allBalls();
    for (const b of balls) {
      const m = b.userData as SliceBallMeta;
      if (m.cooldown > 0) m.cooldown = Math.max(0, m.cooldown - dt);
    }

    // Continuous blade-segment collision slicing -> each hit doubles the ball cleanly
    if (!this.climaxReached && balls.length < this.maxBalls) {
      const { ax, ay, bx, by } = this.bladeEndpoints(this.currentTheta);
      const nx = Math.cos(this.currentTheta);
      const ny = -Math.sin(this.currentTheta);
      let currentCount = balls.length;

      for (const b of balls) {
        if (currentCount >= this.maxBalls) break;
        const m = b.userData as SliceBallMeta;
        if (m.cooldown > 0) continue;
        const pos = this.world.getBallPos(b);
        const { distSq, s } = pointToSegmentDistSq(pos.x, pos.y, ax, ay, bx, by);
        const reach = b.radius + 7;
        if (s >= 0.08 && distSq <= reach * reach) {
          this.doubleBall(b, nx, ny, simTime);
          currentCount += 1;
        }
      }
    }

    const pairs = this.world.step(dt);
    if (pairs.length > 0 && simTime - this.lastImpactAudio >= 0.095) {
      for (const p of pairs) {
        if (!p.started) continue;
        if (this.world.isWallHandle(p.handleA) || this.world.isWallHandle(p.handleB)) {
          const ball = this.ballLookup.get(p.handleA) ?? this.ballLookup.get(p.handleB);
          const x = ball ? this.world.getBallPos(ball).x : 0;
          this.lastImpactAudio = simTime;
          this.ctx.emitAudio({
            timeSec: simTime,
            kind: "melody",
            velocity: 0.6,
            pan: Math.max(-0.8, Math.min(0.8, x / this.ringRadius)),
          });
          break;
        }
      }
    }

    // Update sparks
    this.sparks = this.sparks.filter((sp) => {
      sp.life -= dt;
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      return sp.life > 0;
    });

    // Throttled true packing density evaluation
    if (this.tickCounter % 10 === 0) {
      const circles = this.world.allBalls().map((b) => {
        const pos = this.world.getBallPos(b);
        return { x: pos.x, y: pos.y, radius: b.radius };
      });
      const arenaArea = Math.PI * this.ringRadius * this.ringRadius;
      this.fillStats = evaluateContainerFill(circles, {
        arenaAreaPx2: arenaArea,
        bottomY: this.ringRadius,
        targetTopY: -this.ringRadius * 0.88,
        minAreaDensity: 0.745,
        minHeightRatio: 0.90,
      });

      if (!this.climaxReached && this.fillStats.isTrulyFull) {
        this.climaxReached = true;
        this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.95, pan: 0 });
      }
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    const pulse = this.climaxReached ? 1.0 : this.slashFlash * 0.45;
    drawStudioBackdrop(gfx, this.accentColor, pulse);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;

    // Luminous circular arena border
    drawLuminousRing(ctx, 0, 0, this.ringRadius, {
      color: this.climaxReached ? "#FFE066" : "#EDF3FF",
      glowColor: this.climaxReached ? "#FFD60A" : this.accentColor,
      thickness: 7.5,
      glowBlur: this.climaxReached ? 34 : 22,
    });

    // Soft pendulum motion arc trail inside the ring
    const { ax: px, ay: py } = this.bladeEndpoints(this.currentTheta);
    if (this.trailAngles.length > 1) {
      for (let i = 0; i < this.trailAngles.length - 1; i++) {
        const a0 = this.trailAngles[i]!;
        const a1 = this.trailAngles[i + 1]!;
        const frac = (i + 1) / this.trailAngles.length;
        ctx.save();
        ctx.strokeStyle = rgba({ r: 255, g: 77, b: 109 }, frac * 0.22);
        ctx.lineWidth = 5;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(px + Math.sin(a0) * (this.bladeLen * 0.25), py + Math.cos(a0) * (this.bladeLen * 0.25));
        ctx.lineTo(px + Math.sin(a0) * this.bladeLen, py + Math.cos(a0) * this.bladeLen);
        ctx.lineTo(px + Math.sin(a1) * this.bladeLen, py + Math.cos(a1) * this.bladeLen);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 3D glossy spheres
    const balls = this.world.allBalls();
    const useGlow = balls.length <= 96;
    for (const b of balls) {
      const pos = this.world.getBallPos(b);
      const meta = b.userData as SliceBallMeta;
      drawGlossySphere(ctx, pos.x, pos.y, b.radius, hslToRgb(meta.hue, 0.9, 0.56), {
        glow: useGlow,
        glowAlpha: 0.42,
      });
    }

    // Cut sparks
    for (const sp of this.sparks) {
      const alpha = Math.max(0, sp.life / sp.maxLife);
      ctx.save();
      ctx.fillStyle = rgba(hslToRgb(sp.hue, 0.95, 0.72), alpha);
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Detailed top-mounted Pendulum Katana Sword
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-this.currentTheta);

    // Metallic tapered katana blade extending downward along +Y
    const bladeGrad = ctx.createLinearGradient(-12, 0, 12, 0);
    bladeGrad.addColorStop(0, "#CBD5E1");
    bladeGrad.addColorStop(0.45, "#FFFFFF");
    bladeGrad.addColorStop(1, "#64748B");

    ctx.shadowColor = this.accentColor;
    ctx.shadowBlur = 16 + this.slashFlash * 10;
    ctx.fillStyle = bladeGrad;
    ctx.beginPath();
    ctx.moveTo(-7.5, 0);
    ctx.lineTo(7.5, 0);
    ctx.lineTo(5.2, this.bladeLen - 46);
    ctx.lineTo(0, this.bladeLen);
    ctx.lineTo(-4.5, this.bladeLen - 34);
    ctx.closePath();
    ctx.fill();

    // Glowing razor edge along the sword spine/edge
    ctx.strokeStyle = "#FF4D6D";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(7.5, 2);
    ctx.lineTo(5.2, this.bladeLen - 46);
    ctx.lineTo(0, this.bladeLen);
    ctx.stroke();

    // Hilt (tsuka) extending above the top pivot pin + gold guard (tsuba)
    ctx.shadowBlur = 6;
    ctx.fillStyle = "#1E293B";
    ctx.beginPath();
    ctx.roundRect(-8, -86, 16, 86, 6);
    ctx.fill();
    ctx.strokeStyle = "#94A3B8";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Cross-wrap diamonds on hilt
    ctx.strokeStyle = "#FF4D6D";
    ctx.lineWidth = 2;
    for (let y = -74; y <= -16; y += 14) {
      ctx.beginPath();
      ctx.moveTo(-6, y);
      ctx.lineTo(6, y + 7);
      ctx.moveTo(6, y);
      ctx.lineTo(-6, y + 7);
      ctx.stroke();
    }

    // Gold oval guard (tsuba) + glowing top hinge pin
    ctx.fillStyle = "#F59E0B";
    ctx.beginPath();
    ctx.ellipse(0, 0, 26, 7.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#FEF3C7";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = "#FFFFFF";
    ctx.beginPath();
    ctx.arc(0, 0, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  getSnapshot(): SceneSnapshot {
    const count = this.world.allBalls().length;
    const pct = Math.round(this.fillStats.fillRatio * 100);
    const unit = count === 1 ? "BALL" : "BALLS";
    return {
      fillRatio: this.fillStats.fillRatio,
      count,
      metricLabel: `${count.toLocaleString()} ${unit} · ${pct}% FULL`,
      isComplete: this.climaxReached,
      climaxReached: this.climaxReached,
    };
  }

  dispose(): void {
    this.world?.free();
  }
}
