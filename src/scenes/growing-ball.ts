import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import {
  drawGlossySphere,
  drawLuminousRing,
  drawRibbonTrail,
  drawStudioBackdrop,
  hslToRgb,
} from "../render/shaders-2d.js";

/**
 * One Ball Grows Until It Fills the Ring:
 * A single glowing ball bounces inside a luminous ring and grows a little on every bounce
 * until it truly fills the whole arena.
 */
export class GrowingBallScene implements MotionScene {
  readonly id = "growing-ball";
  readonly title = "One Ball Grows Until It Fills the Ring";
  readonly defaultHook = "Every bounce makes it **BIGGER**";
  readonly accentColor = "#F472B6";
  readonly defaultAudio = {
    mode: "stem-slice" as const,
    midiTrack: "ode-to-joy",
    instrument: "kalimba" as const,
    foleyKit: "glass-marble" as const,
  };

  private ctx!: SceneContext;
  private ringR = 380;
  private r0 = 26;
  private r = 26;
  private fullR = 0.965 * 380;
  private growth = 6.5;
  private minSpeed = 520;
  private gravity = 900;
  private pos = { x: 0, y: -120 };
  private vel = { x: 260, y: 0 };
  private hue = 0.92;
  private growCd = 0;
  private bounces = 0;
  private trail: Array<{ x: number; y: number }> = [];
  private tick = 0;
  private flash = 0;
  private complete = false;
  private lastAudio = -1;

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    this.ringR = Number(ctx.config.sceneParams.ringRadius ?? 380);
    this.growth = Number(ctx.config.sceneParams.growthPerBounce ?? 6.5);
    this.minSpeed = Number(ctx.config.sceneParams.minSpeed ?? 520);
    this.fullR = 0.965 * this.ringR;
    this.r = this.r0;
    const dir = ctx.rng.next() < 0.5 ? -1 : 1;
    this.vel = { x: dir * ctx.rng.range(220, 320), y: 0 };
    this.pos = { x: 0, y: -120 };
    this.hue = ctx.rng.range(0.85, 0.99);
  }

  step(dt: number, simTime: number): void {
    this.flash = Math.max(0, this.flash - dt * 3.5);
    if (this.complete) return;
    this.growCd = Math.max(0, this.growCd - dt);
    this.tick += 1;

    this.vel.y += this.gravity * dt;
    this.pos.x += this.vel.x * dt;
    this.pos.y += this.vel.y * dt;

    const d = Math.hypot(this.pos.x, this.pos.y);
    if (d + this.r >= this.ringR) {
      const nx = this.pos.x / (d || 1);
      const ny = this.pos.y / (d || 1);
      const vn = this.vel.x * nx + this.vel.y * ny;
      if (vn > 0) {
        this.vel.x -= 2 * vn * nx;
        this.vel.y -= 2 * vn * ny;
      }
      const inner = Math.max(0, this.ringR - this.r - 0.5);
      this.pos.x = nx * inner;
      this.pos.y = ny * inner;
      const sp = Math.hypot(this.vel.x, this.vel.y);
      if (sp < this.minSpeed) {
        const k = this.minSpeed / (sp || 1);
        this.vel.x *= k;
        this.vel.y *= k;
      }

      if (this.growCd <= 0) {
        this.growCd = 0.06;
        this.bounces += 1;
        this.r = Math.min(this.fullR, this.r + this.growth);
        this.hue = (this.hue + 0.03) % 1;
        this.flash = 0.7;
        if (simTime - this.lastAudio >= 0.06) {
          this.lastAudio = simTime;
          const pan = Math.max(-0.8, Math.min(0.8, this.pos.x / this.ringR));
          this.ctx.emitAudio({ timeSec: simTime, kind: "melody", velocity: 0.74, pan });
          this.ctx.emitAudio({ timeSec: simTime, kind: "foley", kit: "glass-marble", velocity: 0.55, pan });
        }
        if (this.r >= this.fullR - 1e-6) {
          this.complete = true;
          this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.95, pan: 0 });
        }
      }
    }

    if (this.tick % 2 === 0) {
      this.trail.push({ x: this.pos.x, y: this.pos.y });
      if (this.trail.length > 24) this.trail.shift();
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    drawStudioBackdrop(gfx, this.accentColor, this.complete ? 1 : this.flash * 0.4);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;

    drawLuminousRing(ctx, 0, 0, this.ringR, {
      color: this.complete ? "#FFE066" : "#EDF3FF",
      glowColor: this.complete ? "#FFD60A" : this.accentColor,
      thickness: 7.5,
      glowBlur: this.complete ? 34 : 22,
    });

    const col = hslToRgb(this.hue, 0.9, 0.58);
    if (!this.complete) drawRibbonTrail(ctx, this.trail, col, Math.max(6, this.r * 0.9), 0.5);
    drawGlossySphere(ctx, this.pos.x, this.pos.y, this.r, col, { glow: true, glowAlpha: 0.5 });
  }

  getSnapshot(): SceneSnapshot {
    const prog = (this.r - this.r0) / (this.fullR - this.r0);
    const fill = this.complete ? 1 : Math.min(0.99, Math.max(0, prog));
    const pct = Math.round(fill * 100);
    return {
      fillRatio: fill,
      count: this.bounces,
      metricLabel: `${this.bounces} BOUNCES · ${pct}% FULL`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
