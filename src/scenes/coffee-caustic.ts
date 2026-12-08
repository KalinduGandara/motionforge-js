import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import { reflectVec } from "../physics/analytical.js";
import {
  drawLuminousRing,
  drawStudioBackdrop,
  hslToRgb,
  rgba,
  type RgbColor,
} from "../render/shaders-2d.js";

interface CausticRay {
  p0: { x: number; y: number };
  p1: { x: number; y: number };
  p2: { x: number; y: number };
  p3: { x: number; y: number };
  l1: number;
  l2: number;
  l3: number;
  color: RgbColor;
  stagger: number;
  bounced1: boolean;
  bounced2: boolean;
}

interface HitSpark {
  x: number;
  y: number;
  life: number;
  maxLife: number;
  color: RgbColor;
}

/**
 * Coffee Cup Light Caustic (Top-of-Screen Rays + Synced Audio + Live Stage Counter):
 * 10 -> 100 -> 1,000 parallel rainbow rays stream down from the top edge of the screen
 * into the reflective coffee cup, emitting synced piano & glass notes on every bounce.
 */
export class CoffeeCausticScene implements MotionScene {
  readonly id = "coffee-caustic";
  readonly title = "Coffee Cup Light Caustic";
  readonly defaultHook = "Why does light draw **THIS** shape in a cup?";
  readonly accentColor = "#FF9F1C";
  readonly defaultAudio = {
    mode: "midi-note" as const,
    midiTrack: "fur-elise",
    instrument: "felt-piano" as const,
    foleyKit: "glass-marble" as const,
  };

  private ctx!: SceneContext;
  private cupRadius = 355;
  private stages = [10, 100, 1000];
  private stageDuration = 7.2;
  private raySpeed = 1080;
  private stageIdx = 0;
  private stageTime = 0;
  private rays: CausticRay[] = [];
  private sparks: HitSpark[] = [];
  private noteCooldown = 0;
  private foleyCooldown = 0;
  private complete = false;

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    this.cupRadius = Number(ctx.config.sceneParams.cupRadius ?? 355);
    this.stageDuration = Number(ctx.config.sceneParams.stageDuration ?? 7.2);
    this.setupStage(0);
  }

  private setupStage(idx: number): void {
    this.stageIdx = idx;
    this.stageTime = 0;
    const n = this.stages[idx]!;
    const r = this.cupRadius;
    const yStart = -(this.ctx.viewHeight * 0.5) - 40;
    this.rays = [];
    this.sparks = [];

    for (let i = 0; i < n; i++) {
      const frac = n <= 1 ? 0.5 : i / (n - 1);
      const x = -r * 0.92 + frac * (2 * r * 0.92);
      const yHit = Math.sqrt(Math.max(1, r * r - x * x));
      const nx = -x / r;
      const ny = -yHit / r;
      const r1 = reflectVec(0, 1, nx, ny);
      const mag1 = Math.hypot(r1.x, r1.y) || 1;
      const rx = r1.x / mag1;
      const ry = r1.y / mag1;

      const t2 = Math.max(10, -2 * (x * rx + yHit * ry));
      const x2 = x + rx * t2;
      const y2 = yHit + ry * t2;

      const nx2 = -x2 / r;
      const ny2 = -y2 / r;
      const r2 = reflectVec(rx, ry, nx2, ny2);
      const t3 = Math.max(10, -2 * (x2 * r2.x + y2 * r2.y));
      const x3 = x2 + r2.x * t3;
      const y3 = y2 + r2.y * t3;

      const stagger = idx === 0 ? frac * 2.4 : frac * 2.8;
      this.rays.push({
        p0: { x, y: yStart },
        p1: { x, y: yHit },
        p2: { x: x2, y: y2 },
        p3: { x: x3, y: y3 },
        l1: yHit - yStart,
        l2: t2,
        l3: t3,
        color: hslToRgb((frac * 0.86 + 0.04) % 1, 0.94, 0.58),
        stagger,
        bounced1: false,
        bounced2: false,
      });
    }
  }

  step(dt: number, simTime: number): void {
    if (this.complete) return;
    this.stageTime += dt;
    this.noteCooldown = Math.max(0, this.noteCooldown - dt);
    this.foleyCooldown = Math.max(0, this.foleyCooldown - dt);

    const n = this.stages[this.stageIdx]!;
    const minNoteGap = n <= 20 ? 0.04 : 0.095;
    const minFoleyGap = n <= 20 ? 0.04 : 0.085;

    for (const ray of this.rays) {
      const lt = this.stageTime - ray.stagger;
      if (lt <= 0) continue;
      const dist = lt * this.raySpeed;

      if (!ray.bounced1 && dist >= ray.l1) {
        ray.bounced1 = true;
        const pan = Math.max(-0.8, Math.min(0.8, ray.p1.x / this.cupRadius));
        if (this.sparks.length < 120) {
          this.sparks.push({ x: ray.p1.x, y: ray.p1.y, life: 0.18, maxLife: 0.18, color: ray.color });
        }
        if (this.noteCooldown <= 0) {
          this.noteCooldown = minNoteGap;
          this.ctx.emitAudio({
            timeSec: simTime,
            kind: "melody",
            velocity: n <= 20 ? 0.78 : 0.72,
            pan,
          });
        }
        if (this.foleyCooldown <= 0) {
          this.foleyCooldown = minFoleyGap;
          this.ctx.emitAudio({
            timeSec: simTime,
            kind: "foley",
            kit: "glass-marble",
            velocity: 0.45,
            pan,
          });
        }
      } else if (!ray.bounced2 && dist >= ray.l1 + ray.l2) {
        ray.bounced2 = true;
        const pan = Math.max(-0.8, Math.min(0.8, ray.p2.x / this.cupRadius));
        if (this.noteCooldown <= 0) {
          this.noteCooldown = n <= 20 ? 0.095 : minNoteGap;
          this.ctx.emitAudio({
            timeSec: simTime,
            kind: "melody",
            velocity: 0.62,
            pan,
          });
        }
      }
    }

    this.sparks = this.sparks.filter((sp) => {
      sp.life -= dt;
      return sp.life > 0;
    });

    if (this.stageTime >= this.stageDuration) {
      if (this.stageIdx + 1 < this.stages.length) {
        this.setupStage(this.stageIdx + 1);
      } else {
        this.complete = true;
        this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.9, pan: 0 });
      }
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    const overall = (this.stageIdx + Math.min(1, this.stageTime / this.stageDuration)) / this.stages.length;
    drawStudioBackdrop(gfx, this.accentColor, overall * 0.4);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;
    const r = this.cupRadius;
    const n = this.stages[this.stageIdx]!;

    // Coffee cup handle
    drawLuminousRing(ctx, r * 0.96, 0, r * 0.23, {
      color: "#F3F6FF",
      glowColor: "#FF9F1C",
      thickness: 10,
      glowBlur: 14,
      startAngle: -Math.PI * 0.42,
      endAngle: Math.PI * 0.42,
    });

    // Additive glowing rays entering from top of screen -> cup floor -> caustic reflections
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    const width = n <= 20 ? 3.2 : n <= 150 ? 2.0 : 1.25;
    const alpha = n <= 20 ? 0.88 : n <= 150 ? 0.42 : 0.14;

    for (const ray of this.rays) {
      const lt = this.stageTime - ray.stagger;
      if (lt <= 0) continue;
      const dist = lt * this.raySpeed;

      ctx.strokeStyle = rgba(ray.color, dist < ray.l1 ? alpha : alpha * 0.48);
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(ray.p0.x, ray.p0.y);

      if (dist < ray.l1) {
        const u = dist / Math.max(1e-4, ray.l1);
        ctx.lineTo(ray.p0.x + (ray.p1.x - ray.p0.x) * u, ray.p0.y + (ray.p1.y - ray.p0.y) * u);
        ctx.stroke();
        continue;
      }
      ctx.lineTo(ray.p1.x, ray.p1.y);
      ctx.stroke();

      ctx.strokeStyle = rgba(ray.color, alpha);
      ctx.beginPath();
      ctx.moveTo(ray.p1.x, ray.p1.y);
      const rem1 = dist - ray.l1;
      if (rem1 < ray.l2) {
        const u = rem1 / Math.max(1e-4, ray.l2);
        ctx.lineTo(ray.p1.x + (ray.p2.x - ray.p1.x) * u, ray.p1.y + (ray.p2.y - ray.p1.y) * u);
        ctx.stroke();
        continue;
      }
      ctx.lineTo(ray.p2.x, ray.p2.y);
      ctx.stroke();

      const rem2 = rem1 - ray.l2;
      const u2 = Math.min(1, rem2 / Math.max(1e-4, ray.l3));
      ctx.strokeStyle = rgba(ray.color, alpha * 0.74);
      ctx.beginPath();
      ctx.moveTo(ray.p2.x, ray.p2.y);
      ctx.lineTo(ray.p2.x + (ray.p3.x - ray.p2.x) * u2, ray.p2.y + (ray.p3.y - ray.p2.y) * u2);
      ctx.stroke();
    }

    // Impact glow sparks on wall hits
    for (const sp of this.sparks) {
      const a = Math.max(0, sp.life / sp.maxLife);
      ctx.fillStyle = rgba(sp.color, a * 0.9);
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 4 + (1 - a) * 5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Open-top reflective coffee cup arc (subtle top gap visual + continuous glowing bottom rim)
    drawLuminousRing(ctx, 0, 0, r, {
      color: "#FFFFFF",
      glowColor: "#FFBA49",
      thickness: 6.5,
      glowBlur: 20,
    });
  }

  getSnapshot(): SceneSnapshot {
    const n = this.stages[this.stageIdx]!;
    const progress = (this.stageIdx + Math.min(1, this.stageTime / this.stageDuration)) / this.stages.length;
    return {
      fillRatio: this.complete ? 1.0 : progress,
      count: n,
      metricLabel: `${n.toLocaleString()} RAYS`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
