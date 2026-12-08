import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import {
  drawGlossySphere,
  drawRibbonTrail,
  drawStudioBackdrop,
  hslToRgb,
  rgba,
} from "../render/shaders-2d.js";

const PENTATONIC = [60, 62, 64, 67, 69, 72, 74, 76, 79, 81, 84, 86, 88, 91, 93];

/**
 * 15 Pendulums Make a Perfect Wave:
 * 15 bobs with slightly different frequencies ripple into traveling waves, chaos, and finally
 * fall back into perfect sync exactly at the end of one full cycle.
 */
export class PendulumWaveScene implements MotionScene {
  readonly id = "pendulum-wave";
  readonly title = "15 Pendulums Make a Perfect Wave";
  readonly defaultHook = "Watch them fall back into **PERFECT** sync";
  readonly accentColor = "#60A5FA";
  readonly defaultAudio = {
    mode: "midi-note" as const,
    midiTrack: "canon-in-d",
    instrument: "kalimba" as const,
    foleyKit: "glass-marble" as const,
  };

  private readonly N = 15;
  private ctx!: SceneContext;
  private cycleSec = 24;
  private amp = 0.3;
  private pivotY = -340;
  private phase0 = 0;
  private omega: number[] = [];
  private len: number[] = [];
  private pivotX: number[] = [];
  private theta: number[] = [];
  private lastSign: number[] = [];
  private trails: Array<Array<{ x: number; y: number }>> = [];
  private t = 0;
  private tick = 0;
  private lastAudio = -1;
  private complete = false;
  private flash = 0;

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    this.cycleSec = Number(ctx.config.sceneParams.cycleSec ?? 24);
    this.phase0 = ctx.rng.range(-0.02, 0.02);
    const K = 20;
    const maxLen = 720;
    const spread = 220;
    const wMin = (2 * Math.PI * K) / this.cycleSec;
    for (let k = 0; k < this.N; k++) {
      const w = (2 * Math.PI * (K + k)) / this.cycleSec;
      this.omega.push(w);
      this.len.push(maxLen * (wMin / w) ** 2);
      this.pivotX.push(-spread + (2 * spread * k) / (this.N - 1));
      this.theta.push(this.amp * Math.cos(this.phase0));
      this.lastSign.push(Math.sign(Math.cos(this.phase0)) || 1);
      this.trails.push([]);
    }
  }

  step(dt: number, simTime: number): void {
    this.flash = Math.max(0, this.flash - dt * 3);
    if (this.complete) return;
    this.t += dt;
    this.tick += 1;
    const tEff = Math.min(this.t, this.cycleSec);
    for (let k = 0; k < this.N; k++) {
      const th = this.amp * Math.cos(this.omega[k]! * tEff + this.phase0);
      this.theta[k] = th;
      const s = Math.sign(th) || this.lastSign[k]!;
      if (s !== this.lastSign[k]) {
        this.lastSign[k] = s;
        if (simTime - this.lastAudio >= 0.06) {
          this.lastAudio = simTime;
          this.ctx.emitAudio({
            timeSec: simTime,
            kind: "melody",
            velocity: 0.62,
            pan: Math.max(-0.8, Math.min(0.8, this.pivotX[k]! / 260)),
            midiNote: PENTATONIC[k]!,
            durationSec: 0.5,
          });
        }
      }
      if (this.tick % 2 === 0) {
        const tr = this.trails[k]!;
        tr.push(this.bob(k));
        if (tr.length > 10) tr.shift();
      }
    }
    if (this.t >= this.cycleSec) {
      this.complete = true;
      this.flash = 1;
      this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.95, pan: 0 });
    }
  }

  private bob(k: number): { x: number; y: number } {
    const th = this.theta[k]!;
    return {
      x: this.pivotX[k]! + Math.sin(th) * this.len[k]!,
      y: this.pivotY + Math.cos(th) * this.len[k]!,
    };
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    drawStudioBackdrop(gfx, this.accentColor, this.complete ? 1 : this.flash * 0.4);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;

    // Top support bar
    ctx.save();
    ctx.shadowColor = this.accentColor;
    ctx.shadowBlur = 14;
    ctx.strokeStyle = "#EDF3FF";
    ctx.lineWidth = 6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(this.pivotX[0]! - 24, this.pivotY);
    ctx.lineTo(this.pivotX[this.N - 1]! + 24, this.pivotY);
    ctx.stroke();
    ctx.restore();

    for (let k = 0; k < this.N; k++) {
      const hue = (0.55 + (k / this.N) * 0.42) % 1;
      const col = hslToRgb(hue, 0.88, 0.6);
      const b = this.bob(k);
      drawRibbonTrail(ctx, this.trails[k]!, col, 10, 0.4);
      ctx.save();
      ctx.strokeStyle = rgba(col, 0.45);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(this.pivotX[k]!, this.pivotY);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.restore();
      drawGlossySphere(ctx, b.x, b.y, 15, col, { glow: true, glowAlpha: 0.45 });
    }
  }

  getSnapshot(): SceneSnapshot {
    const fill = this.complete ? 1 : Math.min(0.99, this.t / this.cycleSec);
    const pct = Math.round(fill * 100);
    return {
      fillRatio: fill,
      count: this.N,
      metricLabel: `CYCLE ${pct}% · ${this.N} PENDULUMS`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
