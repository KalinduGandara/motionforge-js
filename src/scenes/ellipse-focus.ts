import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import { rayEllipseIntersection } from "../physics/analytical.js";
import {
  drawGlossySphere,
  drawLuminousRing,
  drawRibbonTrail,
  drawStudioBackdrop,
  hslToRgb,
  type RgbColor,
} from "../render/shaders-2d.js";

interface FocusBall {
  p0: { x: number; y: number };
  p1: { x: number; y: number };
  p2: { x: number; y: number };
  d1: number;
  d2: number;
  traveled: number;
  bounced: boolean;
  arrived: boolean;
  trail: { x: number; y: number }[];
  color: RgbColor;
}

/**
 * Elliptical Focus Convergence (Subpixel Analytical + 3D Glossy Spheres):
 * Waves of 8 -> 24 -> 72 -> 200 spheres launch from Focus 1 in all directions,
 * reflect off the ellipse, and collide simultaneously at Focus 2 at the exact same tick.
 */
export class EllipseFocusScene implements MotionScene {
  readonly id = "ellipse-focus";
  readonly title = "Ellipse Focus Convergence";
  readonly defaultHook = "Will **ALL** balls hit the exact same point?";
  readonly accentColor = "#38BDF8";
  readonly defaultAudio = {
    mode: "midi-note" as const,
    midiTrack: "canon-in-d",
    instrument: "kalimba" as const,
    foleyKit: "glass-marble" as const,
  };

  private ctx!: SceneContext;
  private semiA = 330;
  private semiB = 445;
  private ballSpeed = 235;
  private waves = [8, 24, 72, 200];
  private focusTop = { x: 0, y: -300 };
  private focusBot = { x: 0, y: 300 };
  private waveIdx = 0;
  private balls: FocusBall[] = [];
  private pulseTop = 0;
  private pulseBot = 0;
  private wavePause = 0;
  private hitCooldown = 0;
  private complete = false;

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    this.semiA = Number(ctx.config.sceneParams.semiA ?? 330);
    this.semiB = Number(ctx.config.sceneParams.semiB ?? 445);
    this.ballSpeed = Number(ctx.config.sceneParams.ballSpeed ?? 340);
    const c = Math.sqrt(Math.max(1, Math.abs(this.semiB * this.semiB - this.semiA * this.semiA)));
    this.focusTop = { x: 0, y: -c };
    this.focusBot = { x: 0, y: c };
    this.launchWave(0, 0);
  }

  private launchWave(idx: number, simTime: number): void {
    this.waveIdx = idx;
    const count = this.waves[idx]!;
    this.balls = [];
    this.pulseTop = 1.0;

    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + 0.14 * idx;
      const dx = Math.cos(ang);
      const dy = Math.sin(ang);
      const hit = rayEllipseIntersection(this.focusTop.x, this.focusTop.y, dx, dy, this.semiA, this.semiB);
      const d2 = Math.hypot(this.focusBot.x - hit.x, this.focusBot.y - hit.y);
      this.balls.push({
        p0: { ...this.focusTop },
        p1: { x: hit.x, y: hit.y },
        p2: { ...this.focusBot },
        d1: hit.t,
        d2,
        traveled: 0,
        bounced: false,
        arrived: false,
        trail: [{ ...this.focusTop }],
        color: hslToRgb((i / count + idx * 0.18) % 1, 0.92, 0.58),
      });
    }

    this.ctx.emitAudio({ timeSec: simTime, kind: "melody", velocity: 0.78, pan: 0 });
  }

  step(dt: number, simTime: number): void {
    if (this.complete) return;
    this.pulseTop = Math.max(0, this.pulseTop - dt * 2.4);
    this.pulseBot = Math.max(0, this.pulseBot - dt * 2.1);
    this.hitCooldown = Math.max(0, this.hitCooldown - dt);

    if (this.wavePause > 0) {
      this.wavePause -= dt;
      if (this.wavePause <= 0) {
        if (this.waveIdx + 1 < this.waves.length) {
          this.launchWave(this.waveIdx + 1, simTime);
        } else {
          this.complete = true;
        }
      }
      return;
    }

    let arrivedNow = 0;
    for (const b of this.balls) {
      if (b.arrived) {
        arrivedNow += 1;
        continue;
      }
      b.traveled += this.ballSpeed * dt;
      let pos: { x: number; y: number };
      if (b.traveled < b.d1) {
        const u = b.traveled / Math.max(1e-4, b.d1);
        pos = {
          x: b.p0.x + (b.p1.x - b.p0.x) * u,
          y: b.p0.y + (b.p1.y - b.p0.y) * u,
        };
      } else if (b.traveled < b.d1 + b.d2) {
        if (!b.bounced) {
          b.bounced = true;
          if (this.hitCooldown <= 0) {
            this.hitCooldown = 0.09;
            this.ctx.emitAudio({
              timeSec: simTime,
              kind: "melody",
              velocity: 0.7,
              pan: Math.max(-0.8, Math.min(0.8, b.p1.x / this.semiA)),
            });
          }
        }
        const u = (b.traveled - b.d1) / Math.max(1e-4, b.d2);
        pos = {
          x: b.p1.x + (b.p2.x - b.p1.x) * u,
          y: b.p1.y + (b.p2.y - b.p1.y) * u,
        };
      } else {
        pos = { ...b.p2 };
        b.arrived = true;
        arrivedNow += 1;
      }

      b.trail.push(pos);
      if (b.trail.length > 14) b.trail.shift();
    }

    if (arrivedNow === this.balls.length) {
      this.pulseBot = 1.0;
      this.wavePause = this.waveIdx + 1 < this.waves.length ? 0.72 : 0.2;
      this.ctx.emitAudio({
        timeSec: simTime,
        kind: this.waveIdx + 1 >= this.waves.length ? "climax" : "melody",
        velocity: 0.92,
        pan: 0,
      });
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    drawStudioBackdrop(gfx, this.accentColor, this.pulseBot * 0.65);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;

    // Smooth Skia ellipse outline with luminous bloom
    ctx.save();
    ctx.shadowColor = this.accentColor;
    ctx.shadowBlur = 24;
    ctx.strokeStyle = this.accentColor;
    ctx.lineWidth = 8.5;
    ctx.beginPath();
    ctx.ellipse(0, 0, this.semiA, this.semiB, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.shadowBlur = 6;
    ctx.strokeStyle = "#E8F9FF";
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();

    // Twin focal rings
    drawLuminousRing(ctx, this.focusTop.x, this.focusTop.y, 13 + this.pulseTop * 10, {
      color: "#FFFFFF",
      glowColor: "#38BDF8",
      thickness: 3,
      glowBlur: 18,
    });
    drawLuminousRing(ctx, this.focusBot.x, this.focusBot.y, 20 + this.pulseBot * 18, {
      color: "#FFD60A",
      glowColor: "#FFD60A",
      thickness: 4.5,
      glowBlur: 26 + this.pulseBot * 16,
    });

    const n = this.waves[this.waveIdx]!;
    const ballR = n <= 24 ? 13 : n <= 80 ? 9 : 6.5;

    for (const b of this.balls) {
      drawRibbonTrail(ctx, b.trail, b.color, Math.max(2, ballR * 0.55), 0.36);
    }
    for (const b of this.balls) {
      const pos = b.trail[b.trail.length - 1]!;
      drawGlossySphere(ctx, pos.x, pos.y, ballR, b.color, { glow: n <= 72, glowAlpha: 0.45 });
    }
  }

  getSnapshot(): SceneSnapshot {
    const n = this.waves[this.waveIdx]!;
    const pathLen = 2 * this.semiB;
    const sample = this.balls[0];
    const waveProg = sample ? Math.min(1, sample.traveled / Math.max(1, pathLen)) : 1;
    const overall = (this.waveIdx + waveProg) / this.waves.length;
    return {
      fillRatio: this.complete ? 1.0 : overall,
      count: n,
      metricLabel: `${n} BALLS IN SYNC`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
