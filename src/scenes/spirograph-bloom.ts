import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import {
  drawGlossySphere,
  drawLuminousRing,
  drawStudioBackdrop,
  hslToRgb,
  rgba,
} from "../render/shaders-2d.js";

interface SpiroPreset {
  p: number;
  q: number;
}

const PRESETS: readonly SpiroPreset[] = [
  { p: 13, q: 5 },
  { p: 11, q: 4 },
  { p: 9, q: 4 },
  { p: 17, q: 6 },
  { p: 7, q: 3 },
];

const PENTATONIC = [60, 62, 64, 67, 69, 72, 74, 76, 79, 81, 84, 86, 88, 91, 93];

/**
 * One Pen Draws a Perfect Mandala:
 * A glowing rolling gear traces a single continuous hypotrochoid curve until it closes
 * back on its exact starting point.
 */
export class SpirographBloomScene implements MotionScene {
  readonly id = "spirograph-bloom";
  readonly title = "One Pen Draws a Perfect Mandala";
  readonly defaultHook = "One line... until it **CLOSES** perfectly";
  readonly accentColor = "#2DD4BF";
  readonly defaultAudio = {
    mode: "midi-note" as const,
    midiTrack: "ode-to-joy",
    instrument: "kalimba" as const,
    foleyKit: "glass-marble" as const,
  };

  private ctx!: SceneContext;
  private preset: SpiroPreset = PRESETS[0]!;
  private R = 380;
  private r = 146;
  private d = 124;
  private drawSec = 22;
  private t = 0;
  private progress = 0;
  private theta = 0;
  private rotOffset = 0;
  private points: Array<{ x: number; y: number; frac: number }> = [];
  private prevRad = 0;
  private prevPrevRad = 0;
  private lobeCount = 0;
  private lastMelody = -1;
  private complete = false;
  private postCompleteTime = 0;
  private flash = 0;

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    this.drawSec = Number(ctx.config.sceneParams.drawSec ?? 22);
    this.preset = ctx.rng.pick(PRESETS);
    this.R = 380;
    this.r = (this.R * this.preset.q) / this.preset.p;
    this.d = 0.85 * this.r;
    this.rotOffset = ctx.rng.range(0, Math.PI * 2);
    const p0 = this.evalPoint(0);
    this.points.push({ x: p0.x, y: p0.y, frac: 0 });
    this.prevRad = Math.hypot(p0.x, p0.y);
    this.prevPrevRad = this.prevRad;
  }

  private evalPoint(theta: number): { x: number; y: number; cx: number; cy: number } {
    const k = (this.R - this.r) / this.r;
    const cx0 = (this.R - this.r) * Math.cos(theta);
    const cy0 = (this.R - this.r) * Math.sin(theta);
    const x0 = cx0 + this.d * Math.cos(k * theta);
    const y0 = cy0 - this.d * Math.sin(k * theta);
    const cosR = Math.cos(this.rotOffset);
    const sinR = Math.sin(this.rotOffset);
    return {
      x: x0 * cosR - y0 * sinR,
      y: x0 * sinR + y0 * cosR,
      cx: cx0 * cosR - cy0 * sinR,
      cy: cx0 * sinR + cy0 * cosR,
    };
  }

  step(dt: number, simTime: number): void {
    this.flash = Math.max(0, this.flash - dt * 2.5);
    if (this.complete) {
      this.postCompleteTime += dt;
      return;
    }

    this.t += dt;
    const u = Math.min(1, this.t / this.drawSec);
    // Gentle ease-in-out blended with linear so drawing stays steady and smooth
    const eased = 0.55 * u + 0.45 * (u * u * (3 - 2 * u));
    this.progress = eased;
    const maxTheta = 2 * Math.PI * this.preset.q;
    this.theta = eased * maxTheta;

    const pt = this.evalPoint(this.theta);
    this.points.push({ x: pt.x, y: pt.y, frac: eased });

    const curRad = Math.hypot(pt.x, pt.y);
    // Detect lobe tip (local maximum of distance from origin)
    if (this.points.length >= 3 && this.prevRad > this.prevPrevRad && this.prevRad >= curRad && this.prevRad > this.R * 0.65) {
      if (simTime - this.lastMelody >= 0.08) {
        this.lastMelody = simTime;
        const note = PENTATONIC[this.lobeCount % PENTATONIC.length]!;
        this.lobeCount += 1;
        this.flash = Math.min(1, this.flash + 0.35);
        this.ctx.emitAudio({
          timeSec: simTime,
          kind: "melody",
          velocity: 0.68,
          pan: Math.max(-0.8, Math.min(0.8, pt.x / this.R)),
          midiNote: note,
          durationSec: 0.48,
        });
      }
    }
    this.prevPrevRad = this.prevRad;
    this.prevRad = curRad;

    if (u >= 1) {
      this.complete = true;
      this.flash = 1;
      this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.95, pan: 0 });
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    drawStudioBackdrop(gfx, this.accentColor, this.complete ? 1 : this.flash * 0.4);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;

    const guideFade = this.complete ? Math.max(0, 1 - this.postCompleteTime * 3.5) : 1;

    // Subtle outer fixed ring
    drawLuminousRing(ctx, 0, 0, this.R, {
      color: this.complete ? "#FFE066" : "rgba(220, 240, 255, 0.35)",
      glowColor: this.complete ? "#FFD60A" : this.accentColor,
      thickness: this.complete ? 5 : 2.5,
      glowBlur: this.complete ? 26 : 12,
      alpha: this.complete ? 0.9 : 0.45,
    });

    // Draw hypotrochoid in batches of ~40 segments
    const totalPts = this.points.length;
    if (totalPts > 1) {
      const batchSize = 40;
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (let start = 0; start < totalPts - 1; start += batchSize) {
        const end = Math.min(totalPts - 1, start + batchSize);
        const midPt = this.points[Math.floor((start + end) * 0.5)]!;
        const isNewest = end >= totalPts - 1;
        const hue = (0.46 + midPt.frac * 0.52) % 1;
        const col = hslToRgb(hue, 0.9, isNewest ? 0.68 : 0.58);

        ctx.strokeStyle = rgba(col, isNewest ? 0.98 : 0.88);
        ctx.lineWidth = isNewest ? 3.8 : 2.8;
        if (isNewest || this.complete) {
          ctx.shadowColor = rgba(col, 0.75);
          ctx.shadowBlur = isNewest ? 16 : 8;
        } else {
          ctx.shadowBlur = 0;
        }
        ctx.beginPath();
        ctx.moveTo(this.points[start]!.x, this.points[start]!.y);
        for (let i = start + 1; i <= end; i++) {
          ctx.lineTo(this.points[i]!.x, this.points[i]!.y);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    // Rolling circle + radial arm while drawing (fades out after closure)
    if (guideFade > 0.02) {
      const cur = this.evalPoint(this.theta);
      drawLuminousRing(ctx, cur.cx, cur.cy, this.r, {
        color: "#A5F3FC",
        glowColor: this.accentColor,
        thickness: 2,
        glowBlur: 10,
        alpha: 0.35 * guideFade,
      });

      ctx.save();
      ctx.strokeStyle = `rgba(224, 242, 254, ${(0.55 * guideFade).toFixed(3)})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cur.cx, cur.cy);
      ctx.lineTo(cur.x, cur.y);
      ctx.stroke();

      ctx.fillStyle = `rgba(255, 255, 255, ${(0.7 * guideFade).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(cur.cx, cur.cy, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      const penCol = hslToRgb((0.46 + this.progress * 0.52) % 1, 0.95, 0.7);
      drawGlossySphere(ctx, cur.x, cur.y, 9 * guideFade + 2, penCol, { glow: true, glowAlpha: 0.65 * guideFade });
    }
  }

  getSnapshot(): SceneSnapshot {
    const loopsDone = this.complete ? this.preset.q : Math.min(this.preset.q, Math.floor(this.progress * this.preset.q));
    const fill = this.complete ? 1 : Math.min(0.99, this.progress);
    const pct = Math.round(fill * 100);
    return {
      fillRatio: fill,
      count: loopsDone,
      metricLabel: `${loopsDone} / ${this.preset.q} LOOPS · ${pct}% DRAWN`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
