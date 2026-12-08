import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import {
  darken,
  drawStudioBackdrop,
  hslToRgb,
  lighten,
  rgba,
  type RgbColor,
} from "../render/shaders-2d.js";

interface TrailEntry {
  x: number;
  y: number;
  size: number;
  color: RgbColor;
}

/**
 * Recursive Cell Split (1 -> 4 -> 16 -> 64 -> 256):
 * A glossy rounded neon square bounces under gravity, leaves a smooth ribbon trail,
 * fills its cell to >= 92% width, and subdivides recursively into 4x cells up to 256.
 */
export class CellSplitScene implements MotionScene {
  readonly id = "cell-split";
  readonly title = "Recursive Cell Split 1 to 256";
  readonly defaultHook = "1 → 4 → 16 → 64 → **256** cells";
  readonly accentColor = "#34D399";
  readonly defaultAudio = {
    mode: "stem-slice" as const,
    midiTrack: "gymnopedie-1",
    instrument: "wooden-marimba" as const,
    foleyKit: "felt-pop" as const,
  };

  private ctx!: SceneContext;
  private boxSize = 740;
  private maxLevel = 4; // 4^4 = 256 cells
  private level = 0;
  private gridDim = 1;
  private cellSize = 740;
  private sqSize = 150;
  private growthPerBounce = 38;
  private pos = { x: 0, y: -80 };
  private vel = { x: 520, y: -260 };
  private hue = 0.35;
  private trail: TrailEntry[] = [];
  private trailTimer = 0;
  private growCd = 0;
  private splitFlash = 0;
  private complete = false;

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    this.boxSize = Number(ctx.config.sceneParams.boxSize ?? 740);
    this.maxLevel = Number(ctx.config.sceneParams.maxLevel ?? 4);
    this.initLevel(0, 0);
  }

  private initLevel(level: number, simTime: number): void {
    this.level = level;
    this.gridDim = 2 ** level;
    this.cellSize = this.boxSize / this.gridDim;
    this.sqSize = this.cellSize * 0.22;
    this.growthPerBounce = this.cellSize * 0.056;
    this.pos = { x: 0, y: -this.cellSize * 0.14 };
    const spd = this.cellSize * (1.02 + level * 0.08);
    this.vel = { x: spd * 0.78, y: -spd * 0.44 };
    this.hue = (0.35 + level * 0.17) % 1;
    this.trail = [];
    this.splitFlash = 1.0;

    if (level > 0) {
      this.ctx.emitAudio({ timeSec: simTime, kind: "melody", velocity: 0.84, pan: 0 });
    }
  }

  step(dt: number, simTime: number): void {
    if (this.complete) return;
    this.splitFlash = Math.max(0, this.splitFlash - dt * 3.5);
    this.growCd = Math.max(0, this.growCd - dt);
    this.trailTimer += dt;

    const g = 1480 * (this.cellSize / this.boxSize) * (1 + this.level * 0.32);
    this.vel.y += g * dt;
    this.pos.x += this.vel.x * dt;
    this.pos.y += this.vel.y * dt;

    const halfBound = this.cellSize * 0.5 - this.sqSize * 0.5;
    let bounced = false;
    if (this.pos.x > halfBound) {
      this.pos.x = halfBound;
      this.vel.x = -Math.abs(this.vel.x);
      bounced = true;
    } else if (this.pos.x < -halfBound) {
      this.pos.x = -halfBound;
      this.vel.x = Math.abs(this.vel.x);
      bounced = true;
    }

    if (this.pos.y > halfBound) {
      this.pos.y = halfBound;
      this.vel.y = -Math.max(Math.abs(this.vel.y), this.cellSize * 1.12);
      bounced = true;
    } else if (this.pos.y < -halfBound) {
      this.pos.y = -halfBound;
      this.vel.y = Math.abs(this.vel.y);
      bounced = true;
    }

    if (this.trailTimer >= 0.016) {
      this.trailTimer = 0;
      this.hue = (this.hue + 0.012) % 1;
      this.trail.push({
        x: this.pos.x,
        y: this.pos.y,
        size: this.sqSize,
        color: hslToRgb(this.hue, 0.9, 0.56),
      });
      const maxTrail = this.level <= 2 ? 40 : this.level === 3 ? 18 : 9;
      if (this.trail.length > maxTrail) this.trail.shift();
    }

    if (bounced && this.growCd <= 0) {
      this.growCd = 0.13;
      this.sqSize = Math.min(this.cellSize * 0.95, this.sqSize + this.growthPerBounce);
      this.ctx.emitAudio({
        timeSec: simTime,
        kind: "melody",
        velocity: 0.72,
        pan: Math.max(-0.8, Math.min(0.8, this.pos.x / Math.max(1, halfBound))),
      });

      if (this.sqSize >= this.cellSize * 0.92) {
        if (this.level < this.maxLevel) {
          this.initLevel(this.level + 1, simTime);
        } else {
          this.complete = true;
          this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.92, pan: 0 });
        }
      }
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    drawStudioBackdrop(gfx, this.accentColor, this.splitFlash * 0.5);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;

    const half = this.boxSize * 0.5;
    const dim = this.gridDim;
    const cs = this.cellSize;
    const outlineW = Math.max(1.2, 3.8 - this.level * 0.6);
    const curRgb = hslToRgb(this.hue, 0.92, 0.58);

    for (let gy = 0; gy < dim; gy++) {
      const cy = -half + (gy + 0.5) * cs;
      const fy = gy % 2 === 1 ? -1 : 1;
      for (let gx = 0; gx < dim; gx++) {
        const cx = -half + (gx + 0.5) * cs;
        const fx = gx % 2 === 1 ? -1 : 1;

        for (let i = 0; i < this.trail.length; i++) {
          if (this.level >= 4 && i % 2 === 0) continue;
          const t = this.trail[i]!;
          const op = 0.16 + 0.48 * ((i + 1) / this.trail.length);
          const tx = cx + t.x * fx - t.size * 0.5;
          const ty = cy + t.y * fy - t.size * 0.5;
          const r = Math.min(8, t.size * 0.16);

          ctx.fillStyle = "#080B14";
          ctx.beginPath();
          ctx.roundRect(tx, ty, t.size, t.size, r);
          ctx.fill();

          ctx.strokeStyle = rgba(t.color, op);
          ctx.lineWidth = outlineW;
          ctx.stroke();
        }

        // Current glossy shaded neon square
        const sx = cx + this.pos.x * fx - this.sqSize * 0.5;
        const sy = cy + this.pos.y * fy - this.sqSize * 0.5;
        const r = Math.min(10, this.sqSize * 0.18);
        const grad = ctx.createLinearGradient(sx, sy, sx + this.sqSize, sy + this.sqSize);
        grad.addColorStop(0, rgba(lighten(curRgb, 0.45), 0.95));
        grad.addColorStop(0.55, rgba(curRgb, 0.95));
        grad.addColorStop(1, rgba(darken(curRgb, 0.45), 0.95));

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.roundRect(sx, sy, this.sqSize, this.sqSize, r);
        ctx.fill();

        ctx.strokeStyle = rgba(lighten(curRgb, 0.65), 0.95);
        ctx.lineWidth = outlineW + 0.6;
        ctx.stroke();
      }
    }

    // Crisp subpixel grid lines + glowing outer square frame
    ctx.save();
    ctx.strokeStyle = "rgba(225, 238, 255, 0.35)";
    ctx.lineWidth = Math.max(1.0, 2.4 - this.level * 0.35);
    for (let i = 1; i < dim; i++) {
      const off = -half + i * cs;
      ctx.beginPath();
      ctx.moveTo(off, -half);
      ctx.lineTo(off, half);
      ctx.moveTo(-half, off);
      ctx.lineTo(half, off);
      ctx.stroke();
    }

    ctx.shadowColor = this.accentColor;
    ctx.shadowBlur = 20;
    ctx.strokeStyle = "#EEF4FF";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.roundRect(-half, -half, this.boxSize, this.boxSize, 12);
    ctx.stroke();
    ctx.restore();
  }

  getSnapshot(): SceneSnapshot {
    const cells = this.gridDim * this.gridDim;
    const levelFill = Math.min(1, (this.sqSize / (this.cellSize * 0.92)));
    const overall = this.complete ? 1.0 : Math.min(0.99, (this.level + levelFill) / (this.maxLevel + 1));
    return {
      fillRatio: overall,
      count: cells,
      metricLabel: `${cells} CELLS`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
