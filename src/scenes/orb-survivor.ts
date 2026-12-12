import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import { resolveSceneParams, type SceneParamsOf } from "./params.js";
import {
  drawGlossySphere,
  drawLuminousRing,
  drawStudioBackdrop,
  hslToRgb,
  lighten,
  rgba,
  type RgbColor,
} from "../render/shaders-2d.js";

interface ArenaOrb {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  color: RgbColor;
  escaped: boolean;
  settled: boolean;
  escapeOrder: number;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: RgbColor;
}

function wrapAngle(a: number): number {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

/**
 * Last Orb Standing (Luminous Kinetic Atelier):
 * N numbered 3D glossy jewel-orbs (params.orbs, 36 on the live Short) bounce inside a luminous rotating chrono-ring
 * with a single escape portal. Escaped orbs drop into a frosted elimination dock
 * below until only ONE champion orb survives inside.
 */
export class OrbSurvivorScene implements MotionScene {
  readonly id = "orb-survivor";
  readonly title = "Last Orb Standing";
  readonly defaultHook: string;
  readonly accentColor = "#F472B6";
  readonly defaultAudio = {
    mode: "stem-slice" as const,
    midiTrack: "canon-in-d",
    instrument: "felt-piano" as const,
    foleyKit: "felt-pop" as const,
  };

  private ctx!: SceneContext;
  private readonly totalOrbs: number;
  private readonly ringSpeed: number;
  private orbs: ArenaOrb[] = [];
  private sparks: Spark[] = [];

  private ringCx = 0;
  private ringCy = -165;
  private ringRadius = 285;
  private gapCenter = Math.PI * 0.5;
  private gapHalf = 0.24;
  private omega = 1.45;
  private gravity = 760;

  private trayLeft = -390;
  private trayRight = 390;
  private trayTop = 185;
  private trayBottom = 355;

  private escapedCount = 0;
  private sinceEscape = 0;
  private winnerId = 0;
  private flash = 0;
  private complete = false;
  private lastMelody = -1;
  private lastFoley = -1;

  constructor(params: Record<string, unknown> = {}) {
    const p = resolveSceneParams(this.id, params) as SceneParamsOf<"orb-survivor">;
    this.totalOrbs = p.orbs;
    this.ringSpeed = p.ringSpeed;
    this.defaultHook = `Pick a number **1–${this.totalOrbs}** — who survives last?`;
  }

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    this.orbs = [];
    this.sparks = [];
    this.escapedCount = 0;
    this.sinceEscape = 0;
    this.winnerId = 0;
    this.flash = 0;
    this.complete = false;
    this.lastMelody = -1;
    this.lastFoley = -1;

    const isPortrait = ctx.viewHeight > ctx.viewWidth;
    if (isPortrait) {
      this.ringCx = 0;
      this.ringCy = -155;
      this.ringRadius = 290;
      this.trayLeft = -400;
      this.trayRight = 400;
      this.trayTop = 185;
      this.trayBottom = 350;
    } else {
      this.ringCx = -150;
      this.ringCy = 0;
      this.ringRadius = 310;
      this.trayLeft = 230;
      this.trayRight = 640;
      this.trayTop = -260;
      this.trayBottom = 260;
    }

    this.gapCenter = ctx.rng.range(-Math.PI, Math.PI);
    this.gapHalf = 0.24;
    this.omega = this.ringSpeed;

    const orbR = 23;
    // 36 slots in concentric rings (the layout maximum); orbs fill them from the centre out.
    const slots: Array<{ x: number; y: number }> = [];
    const ringCounts = [1, 6, 12, 17];
    const ringRadii = [0, 56, 114, 174];
    for (let ri = 0; ri < ringCounts.length; ri++) {
      const cnt = ringCounts[ri]!;
      const rad = ringRadii[ri]!;
      const offset = ctx.rng.range(0, Math.PI * 2);
      for (let k = 0; k < cnt; k++) {
        const a = offset + (k / cnt) * Math.PI * 2;
        slots.push({
          x: this.ringCx + Math.cos(a) * rad,
          y: this.ringCy + Math.sin(a) * rad,
        });
      }
    }

    // Shuffle numbers 1..N across slots
    const ids = Array.from({ length: this.totalOrbs }, (_, i) => i + 1);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(ctx.rng.next() * (i + 1));
      const tmp = ids[i]!;
      ids[i] = ids[j]!;
      ids[j] = tmp;
    }

    for (let i = 0; i < this.totalOrbs; i++) {
      const id = ids[i]!;
      const s = slots[i]!;
      const ang = ctx.rng.range(0, Math.PI * 2);
      const spd = ctx.rng.range(120, 260);
      this.orbs.push({
        id,
        x: s.x,
        y: s.y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: orbR,
        color: hslToRgb(((id - 1) / this.totalOrbs + 0.04) % 1, 0.88, 0.58),
        escaped: false,
        settled: false,
        escapeOrder: -1,
      });
    }
  }

  step(dt: number, simTime: number): void {
    this.flash = Math.max(0, this.flash - dt * 3.0);

    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i]!;
      s.life -= dt;
      if (s.life <= 0) {
        this.sparks.splice(i, 1);
        continue;
      }
      s.vy += 320 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
    }

    const remaining = this.totalOrbs - this.escapedCount;
    if (!this.complete) {
      this.gapCenter = wrapAngle(this.gapCenter + this.omega * dt);
      this.sinceEscape += dt;

      // Keep pacing brisk & honest (~20-25s total) without ever stalling
      const targetGap = remaining <= 4 ? 0.25 : 0.26;
      if (this.sinceEscape > 1.35) {
        this.gapHalf = Math.min(0.68, this.gapHalf + dt * 0.24);
      } else {
        this.gapHalf += (targetGap - this.gapHalf) * Math.min(1, dt * 2.5);
      }
    }

    // Integrate active & escaped orbs
    const active: ArenaOrb[] = [];
    for (const o of this.orbs) {
      if (!o.escaped) {
        active.push(o);
        if (this.complete) {
          // Winner gently floats to the center of the golden locked ring
          o.x += (this.ringCx - o.x) * Math.min(1, dt * 4.5);
          o.y += (this.ringCy - o.y) * Math.min(1, dt * 4.5);
          continue;
        }
        o.vy += this.gravity * dt;
        o.x += o.vx * dt;
        o.y += o.vy * dt;

        // Keep kinetic energy lively inside the arena
        const sp = Math.hypot(o.vx, o.vy);
        const minSp = remaining <= 5 ? 360 : 210;
        const maxSp = 740;
        if (sp > maxSp) {
          const k = maxSp / sp;
          o.vx *= k;
          o.vy *= k;
        } else if (sp < minSp && sp > 1) {
          const k = (sp + (minSp - sp) * dt * 4) / sp;
          o.vx *= k;
          o.vy *= k;
        }
      } else {
        // Escaped orb falls smoothly into its ordered slot in the Elimination Dock
        const cols = 12;
        const slotIdx = Math.max(0, o.escapeOrder);
        const col = slotIdx % cols;
        const row = Math.floor(slotIdx / cols);
        const dockR = 17;
        const padX = (this.trayRight - this.trayLeft - 2 * dockR - 24) / (cols - 1);
        const tx = this.trayLeft + 12 + dockR + col * padX;
        const ty = this.trayBottom - 16 - dockR - row * (dockR * 2 + 8);

        if (!o.settled) {
          o.vy += 1250 * dt;
          o.x += (tx - o.x) * Math.min(1, dt * 5.2);
          o.y += o.vy * dt;
          if (o.y >= ty) {
            o.y = ty;
            o.vy = -Math.abs(o.vy) * 0.25;
            if (Math.abs(o.vy) < 40) {
              o.vy = 0;
              o.settled = true;
            }
          }
        } else {
          o.x += (tx - o.x) * Math.min(1, dt * 8);
          o.y = ty;
        }
      }
    }

    if (this.complete) return;

    // Pairwise elastic collisions between active orbs inside the ring
    for (let i = 0; i < active.length; i++) {
      const a = active[i]!;
      for (let j = i + 1; j < active.length; j++) {
        const b = active[j]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const minDist = a.r + b.r;
        const d2 = dx * dx + dy * dy;
        if (d2 > 0 && d2 < minDist * minDist) {
          const d = Math.sqrt(d2);
          const nx = dx / d;
          const ny = dy / d;
          const overlap = (minDist - d) * 0.5;
          a.x -= nx * overlap;
          a.y -= ny * overlap;
          b.x += nx * overlap;
          b.y += ny * overlap;

          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const vn = rvx * nx + rvy * ny;
          if (vn < 0) {
            const imp = -vn * 0.96;
            a.vx -= imp * nx;
            a.vy -= imp * ny;
            b.vx += imp * nx;
            b.vy += imp * ny;
          }
        }
      }
    }

    // Ring boundary & portal escape check
    for (const o of active) {
      if (this.totalOrbs - this.escapedCount <= 1) break;
      const dx = o.x - this.ringCx;
      const dy = o.y - this.ringCy;
      const d = Math.hypot(dx, dy);
      if (d + o.r >= this.ringRadius) {
        const ang = Math.atan2(dy, dx);
        const diff = Math.abs(wrapAngle(ang - this.gapCenter));
        const margin = (o.r * 0.45) / this.ringRadius;
        const nx = dx / (d || 1);
        const ny = dy / (d || 1);
        const vn = o.vx * nx + o.vy * ny;

        if (diff < Math.max(0.08, this.gapHalf - margin) && vn > -40) {
          // Escaped!
          o.escaped = true;
          o.escapeOrder = this.escapedCount;
          this.escapedCount += 1;
          this.sinceEscape = 0;
          this.flash = 0.72;
          o.vx = nx * 160;
          o.vy = Math.max(120, o.vy);

          for (let k = 0; k < 10; k++) {
            const sa = ang + this.ctx.rng.range(-0.9, 0.9);
            const sv = this.ctx.rng.range(90, 290);
            const life = this.ctx.rng.range(0.28, 0.58);
            this.sparks.push({
              x: o.x,
              y: o.y,
              vx: Math.cos(sa) * sv,
              vy: Math.sin(sa) * sv,
              life,
              maxLife: life,
              color: o.color,
            });
          }

          const pan = Math.max(-0.8, Math.min(0.8, (o.x - this.ringCx) / this.ringRadius));
          if (simTime - this.lastMelody >= 0.09) {
            this.lastMelody = simTime;
            this.ctx.emitAudio({
              timeSec: simTime,
              kind: "melody",
              velocity: 0.72 + (this.escapedCount / this.totalOrbs) * 0.22,
              pan,
            });
          }
          if (simTime - this.lastFoley >= 0.08) {
            this.lastFoley = simTime;
            this.ctx.emitAudio({
              timeSec: simTime,
              kind: "foley",
              kit: "felt-pop",
              velocity: 0.58,
              pan,
            });
          }

          if (this.totalOrbs - this.escapedCount === 1) {
            const champ = this.orbs.find((item) => !item.escaped);
            this.winnerId = champ?.id ?? 0;
            this.complete = true;
            this.flash = 1.0;
            this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.95, pan: 0 });
            break;
          }
        } else if (vn > 0) {
          // Bounce off inner ring wall + add slight tangential spin from rotating ring
          const tx = -ny;
          const ty = nx;
          o.vx -= 1.94 * vn * nx;
          o.vy -= 1.94 * vn * ny;
          o.vx += tx * this.omega * 28;
          o.vy += ty * this.omega * 28;

          const inner = this.ringRadius - o.r - 0.5;
          o.x = this.ringCx + nx * inner;
          o.y = this.ringCy + ny * inner;
        }
      }
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    drawStudioBackdrop(gfx, this.accentColor, this.complete ? 1 : this.flash * 0.42);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;

    // 1. Frosted glass Elimination Dock
    ctx.save();
    ctx.fillStyle = "rgba(10, 14, 26, 0.78)";
    ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.roundRect(
      this.trayLeft,
      this.trayTop,
      this.trayRight - this.trayLeft,
      this.trayBottom - this.trayTop,
      18
    );
    ctx.fill();
    ctx.stroke();

    ctx.font = '700 18px "JetBrains Mono", monospace';
    ctx.fillStyle = "rgba(148, 163, 184, 0.72)";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(`ELIMINATED (${this.escapedCount})`, this.trayLeft + 18, this.trayTop + 12);
    ctx.restore();

    // 2. Subtle arena radial ticks
    ctx.save();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
    ctx.lineWidth = 2;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(
        this.ringCx + Math.cos(a) * (this.ringRadius + 10),
        this.ringCy + Math.sin(a) * (this.ringRadius + 10)
      );
      ctx.lineTo(
        this.ringCx + Math.cos(a) * (this.ringRadius + 18),
        this.ringCy + Math.sin(a) * (this.ringRadius + 18)
      );
      ctx.stroke();
    }
    ctx.restore();

    // 3. Rotating Luminous Chrono-Ring (locks golden on completion)
    if (this.complete) {
      drawLuminousRing(ctx, this.ringCx, this.ringCy, this.ringRadius, {
        color: "#FEF08A",
        glowColor: "#F59E0B",
        thickness: 7,
        glowBlur: 24,
        alpha: 1,
      });
    } else {
      drawLuminousRing(ctx, this.ringCx, this.ringCy, this.ringRadius, {
        color: "#F8FAFC",
        glowColor: this.accentColor,
        thickness: 6,
        glowBlur: 20,
        alpha: 0.96,
        startAngle: this.gapCenter + this.gapHalf,
        endAngle: this.gapCenter - this.gapHalf + Math.PI * 2,
      });

      // Glowing portal lip markers
      for (const edge of [this.gapCenter - this.gapHalf, this.gapCenter + this.gapHalf]) {
        const px = this.ringCx + Math.cos(edge) * this.ringRadius;
        const py = this.ringCy + Math.sin(edge) * this.ringRadius;
        drawGlossySphere(ctx, px, py, 6, { r: 244, g: 114, b: 182 }, { glow: true, glowAlpha: 0.9 });
      }
    }

    // 4. Draw escaped orbs (smaller, slightly dimmed in dock) and active orbs (radiant)
    for (const o of this.orbs) {
      const drawR = o.escaped ? 16 : this.complete ? 56 : o.r;
      const col = o.escaped
        ? { r: Math.round(o.color.r * 0.65), g: Math.round(o.color.g * 0.65), b: Math.round(o.color.b * 0.65) }
        : o.color;

      drawGlossySphere(ctx, o.x, o.y, drawR, col, {
        glow: !o.escaped,
        glowAlpha: this.complete ? 0.95 : 0.45,
      });

      // Crisp centered number badge
      ctx.save();
      ctx.font = `800 ${o.escaped ? 15 : this.complete ? 44 : 21}px "Outfit", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "rgba(5, 7, 14, 0.85)";
      ctx.fillText(String(o.id), o.x + 1, o.y + 1.5);
      ctx.fillStyle = "#FFFFFF";
      ctx.fillText(String(o.id), o.x, o.y + 0.5);
      ctx.restore();
    }

    // 5. Winner banner inside arena upon completion
    if (this.complete && this.winnerId > 0) {
      ctx.save();
      ctx.font = '800 34px "Outfit", sans-serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#FEF08A";
      ctx.shadowColor = "#F59E0B";
      ctx.shadowBlur = 16;
      ctx.fillText(`WINNER #${this.winnerId}`, this.ringCx, this.ringCy - 108);
      ctx.restore();
    }

    // 6. Sparks
    for (const s of this.sparks) {
      const a = Math.max(0, s.life / s.maxLife);
      ctx.save();
      ctx.fillStyle = rgba(lighten(s.color, 0.3), a);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  getSnapshot(): SceneSnapshot {
    const remaining = Math.max(1, this.totalOrbs - this.escapedCount);
    const fill = this.complete ? 1 : Math.min(0.99, this.escapedCount / (this.totalOrbs - 1));
    return {
      fillRatio: fill,
      count: remaining,
      metricLabel: this.complete
        ? `CHAMPION #${this.winnerId} SURVIVED`
        : `ORBS INSIDE: ${remaining} / ${this.totalOrbs}`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
