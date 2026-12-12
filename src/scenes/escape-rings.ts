import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import { resolveSceneParams, type SceneParamsOf } from "./params.js";
import {
  drawGlossySphere,
  drawLuminousRing,
  drawRibbonTrail,
  drawStudioBackdrop,
  hslToRgb,
  rgba,
} from "../render/shaders-2d.js";

interface RingState {
  radius: number;
  omega: number;
  gapCenter: number;
  gapHalf: number;
  broken: boolean;
  hue: number;
}

interface Shard {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  hue: number;
}

function wrapAngle(a: number): number {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

/**
 * Escape N Spinning Rings (N = params.rings, 12 on the live Short):
 * One ball bounces inside N concentric rotating rings, each with a gap. Whenever it
 * finds a gap, that ring shatters. The scene is complete once the ball escapes ALL rings.
 */
export class EscapeRingsScene implements MotionScene {
  readonly id = "escape-rings";
  readonly title: string;
  readonly defaultHook: string;
  readonly accentColor = "#22D3EE";
  readonly defaultAudio = {
    mode: "stem-slice" as const,
    midiTrack: "gymnopedie-1",
    instrument: "felt-piano" as const,
    foleyKit: "wood-knock" as const,
  };

  private readonly p: SceneParamsOf<"escape-rings">;
  private readonly RINGS: number;
  private ctx!: SceneContext;
  private rings: RingState[] = [];
  private ballR = 11;
  private speed0 = 760;
  private gravity = 600;
  private pos = { x: 0, y: 0 };
  private vel = { x: 0, y: 0 };
  private escaped = 0;
  private ringTime = 0;
  private shards: Shard[] = [];
  private trail: Array<{ x: number; y: number }> = [];
  private tick = 0;
  private flash = 0;
  private complete = false;
  private lastMelody = -1;
  private lastFoley = -1;

  constructor(params: Record<string, unknown> = {}) {
    this.p = resolveSceneParams(this.id, params) as SceneParamsOf<"escape-rings">;
    this.RINGS = this.p.rings;
    this.title = `Escape ${this.RINGS} Spinning Rings`;
    this.defaultHook = `Can one ball escape **ALL ${this.RINGS}** rings?`;
  }

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    const gap = this.p.gapRad;
    this.speed0 = this.p.ballSpeed;
    for (let i = 0; i < this.RINGS; i++) {
      this.rings.push({
        radius: 70 + 30 * i,
        omega: (0.6 + 0.08 * i) * (i % 2 === 1 ? -1 : 1),
        gapCenter: ctx.rng.range(-Math.PI, Math.PI),
        gapHalf: gap * 0.5,
        broken: false,
        hue: 0.52 + (i / this.RINGS) * 0.45,
      });
    }
    const ang = ctx.rng.range(0, Math.PI * 2);
    this.vel = { x: Math.cos(ang) * this.speed0, y: Math.sin(ang) * this.speed0 };
  }

  private currentRing(): RingState | null {
    for (const r of this.rings) if (!r.broken) return r;
    return null;
  }

  step(dt: number, simTime: number): void {
    this.flash = Math.max(0, this.flash - dt * 3.2);
    this.shards = this.shards.filter((s) => {
      s.life -= dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      return s.life > 0;
    });
    for (const r of this.rings) r.gapCenter = wrapAngle(r.gapCenter + r.omega * dt);
    if (this.complete) return;
    this.tick += 1;

    this.vel.y += this.gravity * dt;
    this.pos.x += this.vel.x * dt;
    this.pos.y += this.vel.y * dt;

    let sp = Math.hypot(this.vel.x, this.vel.y);
    const lo = this.speed0 * 0.75;
    const hi = this.speed0 * 1.5;
    if (sp < lo || sp > hi) {
      const k = Math.min(hi, Math.max(lo, sp)) / (sp || 1);
      this.vel.x *= k;
      this.vel.y *= k;
      sp = Math.hypot(this.vel.x, this.vel.y);
    }

    const ring = this.currentRing();
    if (ring) {
      this.ringTime += dt;
      if (this.ringTime >= 5) {
        this.ringTime = 0;
        ring.gapHalf = Math.min(Math.PI * 0.8, ring.gapHalf * 1.1);
      }
      const d = Math.hypot(this.pos.x, this.pos.y);
      if (d + this.ballR >= ring.radius) {
        const ang = Math.atan2(this.pos.y, this.pos.x);
        const diff = Math.abs(wrapAngle(ang - ring.gapCenter));
        const margin = this.ballR / ring.radius;
        const nx = this.pos.x / (d || 1);
        const ny = this.pos.y / (d || 1);
        const vn = this.vel.x * nx + this.vel.y * ny;
        if (diff < ring.gapHalf - margin && vn > 0) {
          ring.broken = true;
          this.escaped += 1;
          this.ringTime = 0;
          this.flash = 1;
          for (let k = 0; k < 18; k++) {
            const a = this.ctx.rng.range(0, Math.PI * 2);
            const v = this.ctx.rng.range(120, 420);
            const life = this.ctx.rng.range(0.35, 0.8);
            this.shards.push({
              x: Math.cos(ring.gapCenter) * ring.radius,
              y: Math.sin(ring.gapCenter) * ring.radius,
              vx: Math.cos(a) * v,
              vy: Math.sin(a) * v,
              life,
              maxLife: life,
              hue: ring.hue,
            });
          }
          this.ctx.emitAudio({ timeSec: simTime, kind: "melody", velocity: 0.95, pan: Math.max(-0.8, Math.min(0.8, this.pos.x / 400)) });
          if (this.escaped >= this.RINGS) {
            this.complete = true;
            this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.95, pan: 0 });
          }
        } else if (vn > 0) {
          this.vel.x -= 2 * vn * nx;
          this.vel.y -= 2 * vn * ny;
          const inner = ring.radius - this.ballR - 0.5;
          this.pos.x = nx * inner;
          this.pos.y = ny * inner;
          const s2 = Math.hypot(this.vel.x, this.vel.y);
          if (s2 < 380) {
            const k = 380 / (s2 || 1);
            this.vel.x *= k;
            this.vel.y *= k;
          }
          const pan = Math.max(-0.8, Math.min(0.8, this.pos.x / 400));
          if (simTime - this.lastMelody >= 0.08) {
            this.lastMelody = simTime;
            this.ctx.emitAudio({ timeSec: simTime, kind: "melody", velocity: 0.7, pan });
          }
          if (simTime - this.lastFoley >= 0.08) {
            this.lastFoley = simTime;
            this.ctx.emitAudio({ timeSec: simTime, kind: "foley", kit: "wood-knock", velocity: 0.55, pan });
          }
        }
      }
    }

    if (this.tick % 2 === 0) {
      this.trail.push({ x: this.pos.x, y: this.pos.y });
      if (this.trail.length > 22) this.trail.shift();
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    drawStudioBackdrop(gfx, this.accentColor, this.complete ? 1 : this.flash * 0.45);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;

    for (const r of this.rings) {
      if (r.broken) continue;
      const col = hslToRgb(r.hue, 0.85, 0.62);
      drawLuminousRing(ctx, 0, 0, r.radius, {
        color: rgba(col, 1),
        glowColor: rgba(col, 0.8),
        thickness: 4.5,
        glowBlur: 9,
        alpha: 0.95,
        startAngle: r.gapCenter + r.gapHalf,
        endAngle: r.gapCenter - r.gapHalf + Math.PI * 2,
      });
    }

    const ballCol = this.complete ? { r: 255, g: 224, b: 102 } : { r: 240, g: 246, b: 255 };
    drawRibbonTrail(ctx, this.trail, ballCol, 10, 0.5);
    drawGlossySphere(ctx, this.pos.x, this.pos.y, this.ballR, ballCol, { glow: true, glowAlpha: 0.6 });

    for (const s of this.shards) {
      const a = Math.max(0, s.life / s.maxLife);
      ctx.save();
      ctx.fillStyle = rgba(hslToRgb(s.hue, 0.9, 0.7), a);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  getSnapshot(): SceneSnapshot {
    const fill = this.complete ? 1 : Math.min(0.99, this.escaped / this.RINGS);
    const pct = Math.round(fill * 100);
    return {
      fillRatio: fill,
      count: this.escaped,
      metricLabel: `${this.escaped} / ${this.RINGS} RINGS · ${pct}% ESCAPED`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
