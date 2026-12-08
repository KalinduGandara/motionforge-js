import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import {
  drawGlossySphere,
  drawRibbonTrail,
  drawStudioBackdrop,
  hslToRgb,
  rgba,
} from "../render/shaders-2d.js";

const MAJOR = [0, 2, 4, 5, 7, 9, 11];

/**
 * Every Bounce Adds a Side: Triangle to Circle.
 * A ball bounces inside a slowly rotating regular polygon. Each bounce adds one side,
 * until the polygon becomes (almost) a perfect circle at 30 sides.
 */
export class PolygonEvolutionScene implements MotionScene {
  readonly id = "polygon-evolution";
  readonly title = "Every Bounce Adds a Side: Triangle to Circle";
  readonly defaultHook = "3 sides → **30** sides, one bounce at a time";
  readonly accentColor = "#E879F9";
  readonly defaultAudio = {
    mode: "midi-note" as const,
    midiTrack: "canon-in-d",
    instrument: "felt-piano" as const,
    foleyKit: "felt-pop" as const,
  };

  private ctx!: SceneContext;
  private readonly circumR = 390;
  private readonly maxSides = 30;
  private readonly ballR = 16;
  private sides = 3;
  private angle = 0;
  private spin = 0.25;
  private gravity = 900;
  private minSpeed = 600;
  private pos = { x: 0, y: -20 };
  private vel = { x: 300, y: -200 };
  private hue = 0.82;
  private cooldown = 0;
  private flash = 0;
  private bounces = 0;
  private trail: Array<{ x: number; y: number }> = [];
  private tick = 0;
  private complete = false;

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    this.minSpeed = Number(ctx.config.sceneParams.minSpeed ?? 600);
    this.gravity = Number(ctx.config.sceneParams.gravity ?? 900);
    this.angle = ctx.rng.range(0, Math.PI * 2);
    this.hue = ctx.rng.range(0.75, 0.9);
    const a = ctx.rng.range(0, Math.PI * 2);
    this.vel = { x: Math.cos(a) * 520, y: Math.sin(a) * 520 };
    this.pos = { x: ctx.rng.range(-30, 30), y: ctx.rng.range(-30, 30) };
  }

  private inradius(): number {
    return this.circumR * Math.cos(Math.PI / this.sides);
  }

  private vertex(i: number): { x: number; y: number } {
    const a = this.angle + (i / this.sides) * Math.PI * 2;
    return { x: Math.cos(a) * this.circumR, y: Math.sin(a) * this.circumR };
  }

  step(dt: number, simTime: number): void {
    this.flash = Math.max(0, this.flash - dt * 3.2);
    if (this.complete) return;
    this.tick += 1;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.angle += this.spin * dt;

    this.vel.y += this.gravity * dt;
    this.pos.x += this.vel.x * dt;
    this.pos.y += this.vel.y * dt;

    // Find the most violated edge (inward half-plane)
    const n = this.sides;
    let minS = Infinity;
    let minNx = 0;
    let minNy = 0;
    const apothem = this.inradius();
    for (let i = 0; i < n; i++) {
      const mid = this.angle + ((i + 0.5) / n) * Math.PI * 2;
      const nx = -Math.cos(mid); // inward normal
      const ny = -Math.sin(mid);
      // signed distance to the edge line (positive inside): apothem + p . inwardNormal
      const sd = apothem + (this.pos.x * nx + this.pos.y * ny);
      if (sd < minS) {
        minS = sd;
        minNx = nx;
        minNy = ny;
      }
    }

    if (minS < this.ballR) {
      this.pos.x += minNx * (this.ballR - minS);
      this.pos.y += minNy * (this.ballR - minS);
      const vn = this.vel.x * minNx + this.vel.y * minNy;
      if (vn < 0) {
        this.vel.x -= 2 * vn * minNx;
        this.vel.y -= 2 * vn * minNy;
        const sp = Math.hypot(this.vel.x, this.vel.y);
        if (sp < this.minSpeed) {
          const k = this.minSpeed / (sp || 1);
          this.vel.x *= k;
          this.vel.y *= k;
        }
        if (this.cooldown <= 0) {
          this.cooldown = 0.12;
          this.bounces += 1;
          this.hue = (this.hue + 0.025) % 1;
          this.flash = 0.8;
          const idx = Math.max(0, this.sides - 3);
          const note = 48 + MAJOR[idx % 7]! + 12 * (Math.floor(idx / 7) % 3);
          const pan = Math.max(-0.8, Math.min(0.8, this.pos.x / 400));
          this.ctx.emitAudio({ timeSec: simTime, kind: "melody", velocity: 0.78, pan, midiNote: note, durationSec: 0.5 });
          this.ctx.emitAudio({ timeSec: simTime, kind: "foley", kit: "felt-pop", velocity: 0.5, pan });
          if (this.sides < this.maxSides) {
            this.sides += 1;
            // keep ball inside the (now larger) polygon
            const maxD = this.inradius() - this.ballR - 2;
            const d = Math.hypot(this.pos.x, this.pos.y);
            if (d > maxD) {
              this.pos.x *= maxD / d;
              this.pos.y *= maxD / d;
            }
            if (this.sides >= this.maxSides) {
              this.complete = true;
              this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.95, pan: 0 });
            }
          }
        }
      }
    }

    if (this.tick % 2 === 0) {
      this.trail.push({ x: this.pos.x, y: this.pos.y });
      if (this.trail.length > 20) this.trail.shift();
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    drawStudioBackdrop(gfx, this.accentColor, this.complete ? 1 : this.flash * 0.45);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;

    // Polygon outline
    ctx.save();
    ctx.lineJoin = "round";
    ctx.shadowColor = this.complete ? "#FFD60A" : this.accentColor;
    ctx.shadowBlur = 20 + this.flash * 14;
    ctx.strokeStyle = this.complete ? "#FFE066" : "#EEF4FF";
    ctx.lineWidth = 6.5;
    ctx.beginPath();
    for (let i = 0; i < this.sides; i++) {
      const v = this.vertex(i);
      if (i === 0) ctx.moveTo(v.x, v.y);
      else ctx.lineTo(v.x, v.y);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.restore();

    // Vertex dots
    ctx.save();
    ctx.fillStyle = rgba(hslToRgb(this.hue, 0.9, 0.7), 0.95);
    for (let i = 0; i < this.sides; i++) {
      const v = this.vertex(i);
      ctx.beginPath();
      ctx.arc(v.x, v.y, this.sides > 18 ? 3.2 : 5.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    const col = hslToRgb(this.hue, 0.9, 0.58);
    drawRibbonTrail(ctx, this.trail, col, 14, 0.5);
    drawGlossySphere(ctx, this.pos.x, this.pos.y, this.ballR, col, { glow: true, glowAlpha: 0.5 });
  }

  getSnapshot(): SceneSnapshot {
    const fill = this.complete ? 1 : Math.min(0.99, (this.sides - 3) / (this.maxSides - 3));
    const pct = Math.round(fill * 100);
    return {
      fillRatio: fill,
      count: this.sides,
      metricLabel: `${this.sides} SIDES · ${pct}% CIRCLE`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
