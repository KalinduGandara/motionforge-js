import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import { drawGlossySphere, drawRibbonTrail, drawStudioBackdrop, rgba } from "../render/shaders-2d.js";

interface DP {
  th1: number;
  th2: number;
  w1: number;
  w2: number;
  trail: Array<{ x: number; y: number }>;
}

const G = 9.81;

function accel(th1: number, th2: number, w1: number, w2: number): [number, number] {
  const d = th1 - th2;
  const den = 2 - Math.cos(2 * d); // 2*m1 + m2 - m2 cos(2d) with m1=m2=1 -> 3 - cos(2d)
  const denom = 3 - Math.cos(2 * d);
  void den;
  const a1 =
    (-G * 3 * Math.sin(th1) - G * Math.sin(th1 - 2 * th2) - 2 * Math.sin(d) * (w2 * w2 + w1 * w1 * Math.cos(d))) /
    denom;
  const a2 = (2 * Math.sin(d) * (w1 * w1 * 2 + G * 2 * Math.cos(th1) + w2 * w2 * Math.cos(d))) / denom;
  return [a1, a2];
}

function rk4(p: DP, h: number): void {
  const f = (a: number, b: number, c: number, d: number): [number, number, number, number] => {
    const [x, y] = accel(a, b, c, d);
    return [c, d, x, y];
  };
  const k1 = f(p.th1, p.th2, p.w1, p.w2);
  const k2 = f(p.th1 + (h / 2) * k1[0], p.th2 + (h / 2) * k1[1], p.w1 + (h / 2) * k1[2], p.w2 + (h / 2) * k1[3]);
  const k3 = f(p.th1 + (h / 2) * k2[0], p.th2 + (h / 2) * k2[1], p.w1 + (h / 2) * k2[2], p.w2 + (h / 2) * k2[3]);
  const k4 = f(p.th1 + h * k3[0], p.th2 + h * k3[1], p.w1 + h * k3[2], p.w2 + h * k3[3]);
  p.th1 += (h / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
  p.th2 += (h / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
  p.w1 += (h / 6) * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);
  p.w2 += (h / 6) * (k1[3] + 2 * k2[3] + 2 * k3[3] + k4[3]);
}

/**
 * 3 Double Pendulums, 0.001 degrees apart:
 * Three double pendulums start almost identically. The butterfly effect splits them
 * until their paths are completely different.
 */
export class ChaosPendulumsScene implements MotionScene {
  readonly id = "chaos-pendulums";
  readonly title = "3 Double Pendulums, 0.001° Apart";
  readonly defaultHook = "Nearly identical starts... watch them **SPLIT**";
  readonly accentColor = "#F97316";
  readonly defaultAudio = {
    mode: "midi-note" as const,
    midiTrack: "moonlight-sonata",
    instrument: "felt-piano" as const,
    foleyKit: "soft-thud" as const,
  };

  private ctx!: SceneContext;
  private readonly scale = 185;
  private readonly pivot = { x: 0, y: -40 };
  private readonly colors = [
    { r: 34, g: 211, b: 238 },
    { r: 232, g: 121, b: 249 },
    { r: 251, g: 191, b: 36 },
  ];
  private pends: DP[] = [];
  private t = 0;
  private tick = 0;
  private minCompleteSec = 17.5;
  private hardStopSec = 27;
  private peakDivergence = 0;
  private lastMelody = -1;
  private lastSign: number[] = [];
  private flash = 0;
  private complete = false;

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    this.minCompleteSec = Number(ctx.config.sceneParams.minCompleteSec ?? 17.5);
    const base = 2.1 + ctx.rng.range(-0.08, 0.08);
    const offsets = [0, 1.745e-5, 3.49e-5];
    for (const o of offsets) {
      this.pends.push({ th1: base + o, th2: 2.5, w1: 0, w2: 0, trail: [] });
      this.lastSign.push(Math.sign(Math.sin(base + o)) || 1);
    }
  }

  private lower(p: DP): { x: number; y: number } {
    return {
      x: this.pivot.x + (Math.sin(p.th1) + Math.sin(p.th2)) * this.scale,
      y: this.pivot.y + (Math.cos(p.th1) + Math.cos(p.th2)) * this.scale,
    };
  }

  private upper(p: DP): { x: number; y: number } {
    return {
      x: this.pivot.x + Math.sin(p.th1) * this.scale,
      y: this.pivot.y + Math.cos(p.th1) * this.scale,
    };
  }

  private divergenceNow(): number {
    let maxD = 0;
    for (let i = 0; i < this.pends.length; i++) {
      for (let j = i + 1; j < this.pends.length; j++) {
        const a = this.lower(this.pends[i]!);
        const b = this.lower(this.pends[j]!);
        maxD = Math.max(maxD, Math.hypot(a.x - b.x, a.y - b.y));
      }
    }
    return maxD / (0.9 * 2 * this.scale);
  }

  step(dt: number, simTime: number): void {
    this.flash = Math.max(0, this.flash - dt * 3);
    if (this.complete) return;
    this.t += dt;
    this.tick += 1;

    const sub = 4;
    for (const p of this.pends) {
      for (let s = 0; s < sub; s++) rk4(p, dt / sub);
    }
    if (this.tick % 2 === 0) {
      for (const p of this.pends) {
        p.trail.push(this.lower(p));
        if (p.trail.length > 220) p.trail.shift();
      }
    }

    for (let i = 0; i < this.pends.length; i++) {
      const sgn = Math.sign(Math.sin(this.pends[i]!.th1)) || this.lastSign[i]!;
      if (sgn !== this.lastSign[i]) {
        this.lastSign[i] = sgn;
        if (simTime - this.lastMelody >= 0.12) {
          this.lastMelody = simTime;
          this.ctx.emitAudio({
            timeSec: simTime,
            kind: "melody",
            velocity: 0.62,
            pan: Math.max(-0.8, Math.min(0.8, this.lower(this.pends[i]!).x / 400)),
          });
        }
      }
    }

    this.peakDivergence = Math.max(this.peakDivergence, this.divergenceNow());
    const cur = this.peakDivergence;
    const done = (cur >= 1 && this.t >= this.minCompleteSec) || (this.t >= this.hardStopSec && cur >= 0.8);
    if (done) {
      this.complete = true;
      this.flash = 1;
      this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.95, pan: 0 });
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    drawStudioBackdrop(gfx, this.accentColor, this.complete ? 1 : this.flash * 0.4);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < this.pends.length; i++) {
      drawRibbonTrail(ctx, this.pends[i]!.trail, this.colors[i]!, 5, 0.85);
    }
    ctx.restore();

    for (let i = 0; i < this.pends.length; i++) {
      const p = this.pends[i]!;
      const col = this.colors[i]!;
      const u = this.upper(p);
      const l = this.lower(p);
      ctx.save();
      ctx.strokeStyle = rgba(col, 0.75);
      ctx.lineWidth = 2.4;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(this.pivot.x, this.pivot.y);
      ctx.lineTo(u.x, u.y);
      ctx.lineTo(l.x, l.y);
      ctx.stroke();
      ctx.restore();
      drawGlossySphere(ctx, u.x, u.y, 9, col, { glow: false });
      drawGlossySphere(ctx, l.x, l.y, 15, col, { glow: true, glowAlpha: 0.55 });
    }

    ctx.save();
    ctx.fillStyle = "#FFFFFF";
    ctx.shadowColor = this.accentColor;
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.arc(this.pivot.x, this.pivot.y, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  getSnapshot(): SceneSnapshot {
    const fill = this.complete ? 1 : Math.min(0.99, this.peakDivergence);
    const pct = Math.round(fill * 100);
    return {
      fillRatio: fill,
      count: this.pends.length,
      metricLabel: `DIVERGENCE ${pct}% · ${this.pends.length} PENDULUMS`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
