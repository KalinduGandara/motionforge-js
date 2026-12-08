import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import {
  darken,
  drawGlossySphere,
  drawRibbonTrail,
  drawStudioBackdrop,
  hslToRgb,
  lighten,
  rgba,
  type RgbColor,
} from "../render/shaders-2d.js";

interface CrystalPane {
  theta: number;
  rInner: number;
  rOuter: number;
  broken: boolean;
  hue: number;
  breakTime: number;
}

interface CrystalShard {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vrot: number;
  size: number;
  life: number;
  maxLife: number;
  color: RgbColor;
}

interface PulseRing {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  life: number;
  maxLife: number;
  color: RgbColor;
}

/**
 * Prism Spiral Shatter (Luminous Kinetic Atelier):
 * A glowing photon orb enters an Archimedean crystal spiral filled with 220 beveled
 * luminous glass panes. Each shattered pane accelerates the orb and pitches up the
 * cascade until it detonates the singularity core at the center.
 */
export class PrismSpiralScene implements MotionScene {
  readonly id = "prism-spiral";
  readonly title = "Prism Spiral Shatter";
  readonly defaultHook = "Watch speed hit **1,200** inside the prism spiral";
  readonly accentColor = "#38BDF8";
  readonly defaultAudio = {
    mode: "stem-slice" as const,
    midiTrack: "mountain-king",
    instrument: "wooden-marimba" as const,
    foleyKit: "glass-marble" as const,
  };

  private ctx!: SceneContext;
  private panes: CrystalPane[] = [];
  private shards: CrystalShard[] = [];
  private pulses: PulseRing[] = [];
  private trail: Array<{ x: number; y: number }> = [];

  // Archimedean spiral: r(theta) = rCore + b * theta
  private readonly turns = 5.25;
  private readonly rCore = 42;
  private readonly trackWidth = 56;
  private readonly totalPanes = 220;
  private thetaStart = 0;
  private thetaEnd = 0;
  private b = 0;

  private orbTheta = 0;
  private speed = 110;
  private brokenCount = 0;
  private flash = 0;
  private complete = false;
  private lastMelody = -1;
  private lastFoley = -1;
  private tick = 0;
  private stageOffsetY = -65;

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    this.panes = [];
    this.shards = [];
    this.pulses = [];
    this.trail = [];
    this.brokenCount = 0;
    this.flash = 0;
    this.complete = false;
    this.lastMelody = -1;
    this.lastFoley = -1;
    this.tick = 0;

    const isPortrait = ctx.viewHeight > ctx.viewWidth;
    this.stageOffsetY = isPortrait ? -70 : 0;

    this.thetaEnd = 0.25;
    this.thetaStart = this.turns * Math.PI * 2;
    this.b = this.trackWidth / (Math.PI * 2);

    this.orbTheta = this.thetaStart;
    this.speed = 115 + ctx.rng.range(-4, 6);

    // Distribute crystal panes evenly in arc-length from outer entrance to inner core
    const totalArc = this.arcLength(this.thetaStart) - this.arcLength(this.thetaEnd);
    for (let i = 0; i < this.totalPanes; i++) {
      // Leave a short runway at the outer lip for immediate motion readability
      const frac = 0.025 + (i / (this.totalPanes - 1)) * 0.965;
      const targetArc = this.arcLength(this.thetaStart) - frac * totalArc;
      const th = this.thetaForArc(targetArc);
      const rMid = this.rCore + this.b * th;
      const hue = (0.56 + frac * 0.62) % 1;
      this.panes.push({
        theta: th,
        rInner: rMid - this.trackWidth * 0.44,
        rOuter: rMid + this.trackWidth * 0.44,
        broken: false,
        hue,
        breakTime: -1,
      });
    }
  }

  private arcLength(theta: number): number {
    // Exact integral of sqrt(r^2 + b^2) dtheta where r = rCore + b*theta
    const u = (this.rCore + this.b * theta) / this.b;
    const sq = Math.sqrt(u * u + 1);
    return 0.5 * this.b * (u * sq + Math.asinh(u));
  }

  private thetaForArc(target: number): number {
    let lo = this.thetaEnd;
    let hi = this.thetaStart;
    for (let i = 0; i < 22; i++) {
      const mid = (lo + hi) * 0.5;
      if (this.arcLength(mid) < target) lo = mid;
      else hi = mid;
    }
    return (lo + hi) * 0.5;
  }

  private spiralPoint(theta: number, rOffset = 0): { x: number; y: number } {
    const r = this.rCore + this.b * theta + rOffset;
    return {
      x: Math.cos(theta) * r,
      y: Math.sin(theta) * r + this.stageOffsetY,
    };
  }

  step(dt: number, simTime: number): void {
    this.flash = Math.max(0, this.flash - dt * 3.4);

    for (let i = this.shards.length - 1; i >= 0; i--) {
      const s = this.shards[i]!;
      s.life -= dt;
      if (s.life <= 0) {
        this.shards.splice(i, 1);
        continue;
      }
      s.vy += 260 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.rot += s.vrot * dt;
    }

    for (let i = this.pulses.length - 1; i >= 0; i--) {
      const p = this.pulses[i]!;
      p.life -= dt;
      if (p.life <= 0) {
        this.pulses.splice(i, 1);
        continue;
      }
      const prog = 1 - p.life / p.maxLife;
      p.radius = p.maxRadius * (0.2 + 0.8 * prog);
    }

    if (this.complete) return;
    this.tick += 1;

    // Advance inward along spiral using current linear speed (px/s)
    const r = this.rCore + this.b * this.orbTheta;
    const dsPerDtheta = Math.sqrt(r * r + this.b * this.b);
    const dTheta = (this.speed * dt) / Math.max(10, dsPerDtheta);
    this.orbTheta = Math.max(this.thetaEnd, this.orbTheta - dTheta);

    const orbPos = this.spiralPoint(this.orbTheta);

    // Check crystal panes passed by orbTheta
    for (let i = this.brokenCount; i < this.panes.length; i++) {
      const pane = this.panes[i]!;
      if (!pane.broken && this.orbTheta <= pane.theta) {
        pane.broken = true;
        pane.breakTime = simTime;
        this.brokenCount += 1;

        // Smooth exponential-feeling acceleration from ~115 up to ~1,240
        const progress = this.brokenCount / this.totalPanes;
        this.speed = 115 + 1125 * Math.pow(progress, 1.85);
        this.flash = Math.min(1, 0.25 + progress * 0.65);

        const col = hslToRgb(pane.hue, 0.9, 0.62);
        const pos = this.spiralPoint(pane.theta);

        // Emit beveled crystal shards
        const shardCount = progress > 0.7 ? 5 : 7;
        for (let k = 0; k < shardCount; k++) {
          const ang = this.ctx.rng.range(0, Math.PI * 2);
          const spd = this.ctx.rng.range(95, 310) * (0.8 + progress * 0.6);
          const life = this.ctx.rng.range(0.32, 0.72);
          this.shards.push({
            x: pos.x + this.ctx.rng.range(-10, 10),
            y: pos.y + this.ctx.rng.range(-10, 10),
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd - 40,
            rot: this.ctx.rng.range(0, Math.PI * 2),
            vrot: this.ctx.rng.range(-9, 9),
            size: this.ctx.rng.range(5, 11),
            life,
            maxLife: life,
            color: col,
          });
        }

        if (this.brokenCount % 4 === 0 || progress > 0.85) {
          this.pulses.push({
            x: pos.x,
            y: pos.y,
            radius: 10,
            maxRadius: 48 + progress * 36,
            life: 0.28,
            maxLife: 0.28,
            color: col,
          });
        }

        const pan = Math.max(-0.8, Math.min(0.8, pos.x / 360));
        const minGap = Math.max(0.055, 0.14 - progress * 0.08);
        if (simTime - this.lastMelody >= minGap) {
          this.lastMelody = simTime;
          this.ctx.emitAudio({
            timeSec: simTime,
            kind: "melody",
            velocity: 0.65 + progress * 0.3,
            pan,
          });
        }
        if (simTime - this.lastFoley >= Math.max(0.045, minGap * 0.85)) {
          this.lastFoley = simTime;
          this.ctx.emitAudio({
            timeSec: simTime,
            kind: "foley",
            kit: "glass-marble",
            velocity: 0.45 + progress * 0.35,
            pan,
          });
        }
      } else {
        break;
      }
    }

    if (this.tick % 2 === 0) {
      this.trail.push(orbPos);
      if (this.trail.length > 26) this.trail.shift();
    }

    if (this.brokenCount >= this.totalPanes && this.orbTheta <= this.thetaEnd + 0.05) {
      this.complete = true;
      this.flash = 1.0;
      const corePos = { x: 0, y: this.stageOffsetY };
      this.pulses.push({
        x: corePos.x,
        y: corePos.y,
        radius: 18,
        maxRadius: 340,
        life: 0.6,
        maxLife: 0.6,
        color: { r: 255, g: 224, b: 102 },
      });
      for (let k = 0; k < 56; k++) {
        const ang = (k / 56) * Math.PI * 2 + this.ctx.rng.range(-0.08, 0.08);
        const spd = this.ctx.rng.range(160, 560);
        const life = this.ctx.rng.range(0.55, 1.1);
        this.shards.push({
          x: corePos.x,
          y: corePos.y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          rot: ang,
          vrot: this.ctx.rng.range(-10, 10),
          size: this.ctx.rng.range(6, 13),
          life,
          maxLife: life,
          color: hslToRgb((0.12 + k / 56) % 1, 0.95, 0.65),
        });
      }
      this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.95, pan: 0 });
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    const progress = this.brokenCount / this.totalPanes;
    drawStudioBackdrop(gfx, this.accentColor, this.complete ? 1 : this.flash * 0.4);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;

    const cy = this.stageOffsetY;

    // 1. Subtle inner spiral corridor glow
    ctx.save();
    ctx.beginPath();
    const steps = 420;
    for (let i = 0; i <= steps; i++) {
      const th = this.thetaEnd + (i / steps) * (this.thetaStart - this.thetaEnd);
      const r = this.rCore + this.b * th;
      const x = Math.cos(th) * r;
      const y = Math.sin(th) * r + cy;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "rgba(56, 189, 248, 0.08)";
    ctx.lineWidth = this.trackWidth * 0.92;
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();

    // 2. Unbroken luminous crystal panes (beveled glass bars spanning the corridor)
    const paneThickness = 6.5;
    for (let i = this.brokenCount; i < this.panes.length; i++) {
      const p = this.panes[i]!;
      const col = hslToRgb(p.hue, 0.88, 0.58);
      const hi = lighten(col, 0.52);
      const lo = darken(col, 0.35);

      const cos = Math.cos(p.theta);
      const sin = Math.sin(p.theta);
      const x1 = cos * p.rInner;
      const y1 = sin * p.rInner + cy;
      const x2 = cos * p.rOuter;
      const y2 = sin * p.rOuter + cy;

      ctx.save();
      const grad = ctx.createLinearGradient(x1, y1, x2, y2);
      grad.addColorStop(0, rgba(lo, 0.88));
      grad.addColorStop(0.5, rgba(col, 0.95));
      grad.addColorStop(1, rgba(hi, 0.92));

      ctx.strokeStyle = grad;
      ctx.lineWidth = paneThickness;
      ctx.lineCap = "butt";
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      // Specular glass edge highlight
      ctx.strokeStyle = rgba(hi, 0.45);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x1 - sin * 2, y1 + cos * 2);
      ctx.lineTo(x2 - sin * 2, y2 + cos * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 3. Double luminous spiral guide rails (outer wall + inner wall)
    ctx.save();
    ctx.shadowColor = this.accentColor;
    ctx.shadowBlur = 14;
    ctx.strokeStyle = "rgba(238, 244, 255, 0.92)";
    ctx.lineWidth = 3.2;
    ctx.lineCap = "round";

    for (const rOff of [-this.trackWidth * 0.5, this.trackWidth * 0.5]) {
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const th = this.thetaEnd + (i / steps) * (this.thetaStart - this.thetaEnd);
        const r = Math.max(12, this.rCore + this.b * th + rOff);
        const x = Math.cos(th) * r;
        const y = Math.sin(th) * r + cy;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.restore();

    // 4. Center singularity core (pulses brighter as orb gets closer)
    const coreColor = this.complete
      ? { r: 255, g: 224, b: 102 }
      : hslToRgb((0.55 + progress * 0.42) % 1, 0.92, 0.62);
    drawGlossySphere(ctx, 0, cy, this.complete ? 28 : 18 + progress * 7, coreColor, {
      glow: true,
      glowAlpha: 0.75,
    });

    // 5. Shockwave pulses
    for (const p of this.pulses) {
      const a = Math.max(0, p.life / p.maxLife);
      ctx.save();
      ctx.strokeStyle = rgba(p.color, a * 0.85);
      ctx.lineWidth = 2.5 + a * 3;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 6. Photon orb & ribbon trail
    const orbPos = this.spiralPoint(this.orbTheta);
    const orbCol = this.complete ? { r: 255, g: 228, b: 120 } : { r: 92, g: 235, b: 255 };
    drawRibbonTrail(ctx, this.trail, orbCol, 18, 0.62);
    drawGlossySphere(ctx, orbPos.x, orbPos.y, 17, orbCol, { glow: true, glowAlpha: 0.85 });

    // 7. Shattered crystal shards
    for (const s of this.shards) {
      const a = Math.max(0, s.life / s.maxLife);
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(s.rot);
      ctx.fillStyle = rgba(lighten(s.color, 0.25), a * 0.92);
      ctx.beginPath();
      ctx.moveTo(0, -s.size * 0.7);
      ctx.lineTo(s.size * 0.55, 0);
      ctx.lineTo(0, s.size * 0.7);
      ctx.lineTo(-s.size * 0.55, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // 8. Live Speed badge tucked cleanly above the spiral (inside safe zone)
    const speedDisplay = Math.round(this.speed);
    const badgeY = cy - (this.rCore + this.b * this.thetaStart + this.trackWidth * 0.5) - 52;
    ctx.save();
    ctx.font = '700 32px "JetBrains Mono", monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const label = `SPEED ${speedDisplay.toLocaleString("en-US")}`;
    const pillW = 280;
    const pillH = 52;
    ctx.fillStyle = "rgba(10, 14, 26, 0.84)";
    ctx.strokeStyle = rgba(orbCol, 0.55);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(-pillW * 0.5, badgeY - pillH * 0.5, pillW, pillH, 999);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#F8FAFC";
    ctx.fillText(label, 0, badgeY + 1);
    ctx.restore();
  }

  getSnapshot(): SceneSnapshot {
    const fill = this.complete ? 1 : Math.min(0.99, this.brokenCount / this.totalPanes);
    return {
      fillRatio: fill,
      count: this.brokenCount,
      metricLabel: `${this.brokenCount} / ${this.totalPanes} PANES · SPEED ${Math.round(this.speed)}`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
