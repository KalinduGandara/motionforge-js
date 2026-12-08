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
  revealAt: number; // 0..1 for re-crystallize wave animation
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

interface SpeedRound {
  labelSpeed: number;
  launchPxPerSec: number;
  targetPanes: number; // how many panes this speed breaks before losing momentum
  orbColor: RgbColor;
}

/**
 * Prism Spiral Shatter — Escalating Speed Test (Luminous Kinetic Atelier):
 * Fires photon orbs into an Archimedean crystal spiral at escalating launch speeds
 * (50 → 150 → 400 → 900 → 1,800 → 3,000). Each orb loses kinetic energy shattering
 * beveled glass panes and travels deeper than the previous shot—until the final
 * max-speed shot tears through ALL 220 walls and detonates the singularity core.
 */
export class PrismSpiralScene implements MotionScene {
  readonly id = "prism-spiral";
  readonly title = "Prism Spiral Speed Test";
  readonly defaultHook = "What **SPEED** breaks ALL 220 prism walls?";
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

  private readonly rounds: SpeedRound[] = [
    { labelSpeed: 50, launchPxPerSec: 640, targetPanes: 24, orbColor: { r: 96, g: 165, b: 250 } },
    { labelSpeed: 150, launchPxPerSec: 1020, targetPanes: 58, orbColor: { r: 52, g: 211, b: 153 } },
    { labelSpeed: 400, launchPxPerSec: 1500, targetPanes: 102, orbColor: { r: 168, g: 85, b: 247 } },
    { labelSpeed: 900, launchPxPerSec: 2100, targetPanes: 154, orbColor: { r: 244, g: 114, b: 182 } },
    { labelSpeed: 1800, launchPxPerSec: 2800, targetPanes: 198, orbColor: { r: 251, g: 146, b: 60 } },
    { labelSpeed: 3000, launchPxPerSec: 3600, targetPanes: 220, orbColor: { r: 56, g: 235, b: 255 } },
  ];

  private roundIndex = 0;
  private phase: "shooting" | "stopped" | "resetting" | "complete" = "shooting";
  private phaseTimer = 0;

  private orbTheta = 0;
  private orbSpeed = 0;
  private currentBroken = 0;
  private bestBroken = 0;
  private prevBestTheta = -1;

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
    this.roundIndex = 0;
    this.phase = "shooting";
    this.phaseTimer = 0;
    this.currentBroken = 0;
    this.bestBroken = 0;
    this.prevBestTheta = -1;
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

    // Distribute 220 crystal panes evenly in arc-length from outer entrance to inner core
    const totalArc = this.arcLength(this.thetaStart) - this.arcLength(this.thetaEnd);
    for (let i = 0; i < this.totalPanes; i++) {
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
        revealAt: 1,
      });
    }

    this.launchRound(0);
  }

  private launchRound(index: number): void {
    this.roundIndex = index;
    const rd = this.rounds[index]!;
    this.orbTheta = this.thetaStart;
    this.orbSpeed = rd.launchPxPerSec;
    this.currentBroken = 0;
    this.trail = [];
    this.phase = "shooting";
    this.phaseTimer = 0;
    for (const p of this.panes) {
      p.broken = false;
      p.revealAt = 1;
    }
  }

  private arcLength(theta: number): number {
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

    const rd = this.rounds[this.roundIndex]!;
    const isFinalRound = this.roundIndex === this.rounds.length - 1;

    if (this.phase === "stopped") {
      this.phaseTimer += dt;
      // Short dramatic pause showing where this speed ran out of energy
      if (this.phaseTimer >= 0.36) {
        this.phase = "resetting";
        this.phaseTimer = 0;
        this.trail = [];
        for (const p of this.panes) {
          if (p.broken) p.revealAt = 0;
        }
      }
      return;
    }

    if (this.phase === "resetting") {
      this.phaseTimer += dt;
      const dur = 0.3;
      const frac = Math.min(1, this.phaseTimer / dur);
      for (let i = 0; i < this.panes.length; i++) {
        const p = this.panes[i]!;
        if (p.broken) {
          const threshold = i / Math.max(1, this.currentBroken);
          p.revealAt = Math.max(0, Math.min(1, (frac - threshold * 0.6) / 0.4));
        }
      }
      if (this.phaseTimer >= dur) {
        this.launchRound(this.roundIndex + 1);
      }
      return;
    }

    // Active shooting phase: orb travels inward, decelerating as it smashes through glass walls
    const r = this.rCore + this.b * this.orbTheta;
    const dsPerDtheta = Math.sqrt(r * r + this.b * this.b);
    const dTheta = (this.orbSpeed * dt) / Math.max(10, dsPerDtheta);
    this.orbTheta = Math.max(this.thetaEnd, this.orbTheta - dTheta);

    const orbPos = this.spiralPoint(this.orbTheta);

    // Check crystal panes passed by orbTheta
    for (let i = this.currentBroken; i < this.panes.length; i++) {
      const pane = this.panes[i]!;
      if (!pane.broken && this.orbTheta <= pane.theta) {
        // Did this non-final shot run out of kinetic energy at its target wall?
        if (!isFinalRound && this.currentBroken >= rd.targetPanes) {
          // Bounce off the unbroken glass wall and shatter the orb!
          this.orbTheta = pane.theta + 0.03;
          this.orbSpeed = 0;
          this.prevBestTheta = pane.theta;
          this.phase = "stopped";
          this.phaseTimer = 0;
          this.flash = 0.5;

          const hitPos = this.spiralPoint(pane.theta);
          this.pulses.push({
            x: hitPos.x,
            y: hitPos.y,
            radius: 10,
            maxRadius: 68,
            life: 0.34,
            maxLife: 0.34,
            color: rd.orbColor,
          });
          for (let k = 0; k < 14; k++) {
            const ang = this.ctx.rng.range(0, Math.PI * 2);
            const spd = this.ctx.rng.range(90, 260);
            const life = this.ctx.rng.range(0.28, 0.55);
            this.shards.push({
              x: hitPos.x,
              y: hitPos.y,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd,
              rot: ang,
              vrot: this.ctx.rng.range(-8, 8),
              size: this.ctx.rng.range(4, 8),
              life,
              maxLife: life,
              color: rd.orbColor,
            });
          }
          this.ctx.emitAudio({
            timeSec: simTime,
            kind: "foley",
            kit: "soft-thud",
            velocity: 0.72,
            pan: Math.max(-0.8, Math.min(0.8, hitPos.x / 360)),
          });
          return;
        }

        // Shatter this glass pane!
        pane.broken = true;
        this.currentBroken += 1;
        this.bestBroken = Math.max(this.bestBroken, this.currentBroken);

        // Decelerate smoothly on non-final rounds as kinetic energy is spent; final round powers through!
        const fracOfRound = this.currentBroken / rd.targetPanes;
        if (isFinalRound) {
          this.orbSpeed = rd.launchPxPerSec * (1 - 0.12 * fracOfRound);
        } else {
          this.orbSpeed = Math.max(150, rd.launchPxPerSec * Math.pow(Math.max(0.04, 1 - fracOfRound), 0.52));
        }

        this.flash = Math.min(1, 0.22 + (this.currentBroken / this.totalPanes) * 0.55);
        const col = hslToRgb(pane.hue, 0.9, 0.62);
        const pos = this.spiralPoint(pane.theta);

        const shardCount = this.orbSpeed > 1100 ? 4 : 6;
        for (let k = 0; k < shardCount; k++) {
          const ang = this.ctx.rng.range(0, Math.PI * 2);
          const spd = this.ctx.rng.range(95, 310);
          const life = this.ctx.rng.range(0.28, 0.65);
          this.shards.push({
            x: pos.x + this.ctx.rng.range(-8, 8),
            y: pos.y + this.ctx.rng.range(-8, 8),
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd - 35,
            rot: this.ctx.rng.range(0, Math.PI * 2),
            vrot: this.ctx.rng.range(-9, 9),
            size: this.ctx.rng.range(5, 10),
            life,
            maxLife: life,
            color: col,
          });
        }

        const pan = Math.max(-0.8, Math.min(0.8, pos.x / 360));
        const minGap = Math.max(0.05, 0.13 - (this.roundIndex / this.rounds.length) * 0.075);
        if (simTime - this.lastMelody >= minGap) {
          this.lastMelody = simTime;
          this.ctx.emitAudio({
            timeSec: simTime,
            kind: "melody",
            velocity: 0.62 + (this.currentBroken / this.totalPanes) * 0.34,
            pan,
          });
        }
        if (simTime - this.lastFoley >= Math.max(0.045, minGap * 0.8)) {
          this.lastFoley = simTime;
          this.ctx.emitAudio({
            timeSec: simTime,
            kind: "foley",
            kit: "glass-marble",
            velocity: 0.45 + (this.currentBroken / this.totalPanes) * 0.38,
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

    // Final round completes when all 220 panes are broken and core is reached!
    if (isFinalRound && this.currentBroken >= this.totalPanes && this.orbTheta <= this.thetaEnd + 0.08) {
      this.complete = true;
      this.phase = "complete";
      this.flash = 1.0;
      const corePos = { x: 0, y: this.stageOffsetY };
      this.pulses.push({
        x: corePos.x,
        y: corePos.y,
        radius: 18,
        maxRadius: 360,
        life: 0.65,
        maxLife: 0.65,
        color: { r: 255, g: 224, b: 102 },
      });
      for (let k = 0; k < 60; k++) {
        const ang = (k / 60) * Math.PI * 2 + this.ctx.rng.range(-0.08, 0.08);
        const spd = this.ctx.rng.range(180, 600);
        const life = this.ctx.rng.range(0.55, 1.15);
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
          color: hslToRgb((0.12 + k / 60) % 1, 0.95, 0.65),
        });
      }
      this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.96, pan: 0 });
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    const rd = this.rounds[this.roundIndex]!;
    const progress = this.bestBroken / this.totalPanes;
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

    // 2. Unbroken (or re-crystallizing) beveled crystal panes
    const paneThickness = 6.5;
    for (let i = 0; i < this.panes.length; i++) {
      const p = this.panes[i]!;
      if (p.broken && this.phase !== "resetting") continue;
      const alpha = p.broken ? p.revealAt : 1;
      if (alpha <= 0.02) continue;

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
      ctx.globalAlpha = alpha;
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

      ctx.strokeStyle = rgba(hi, 0.45);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x1 - sin * 2, y1 + cos * 2);
      ctx.lineTo(x2 - sin * 2, y2 + cos * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 3. Previous best high-water mark indicator along the spiral
    if (this.prevBestTheta > 0 && !this.complete) {
      const cos = Math.cos(this.prevBestTheta);
      const sin = Math.sin(this.prevBestTheta);
      const rMid = this.rCore + this.b * this.prevBestTheta;
      ctx.save();
      ctx.strokeStyle = "rgba(254, 240, 138, 0.85)";
      ctx.lineWidth = 3;
      ctx.shadowColor = "#F59E0B";
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.moveTo(cos * (rMid - this.trackWidth * 0.52), sin * (rMid - this.trackWidth * 0.52) + cy);
      ctx.lineTo(cos * (rMid + this.trackWidth * 0.52), sin * (rMid + this.trackWidth * 0.52) + cy);
      ctx.stroke();
      ctx.restore();
    }

    // 4. Double luminous spiral guide rails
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

    // 5. Center singularity core
    const coreColor = this.complete
      ? { r: 255, g: 224, b: 102 }
      : hslToRgb((0.55 + progress * 0.42) % 1, 0.92, 0.62);
    drawGlossySphere(ctx, 0, cy, this.complete ? 30 : 18 + progress * 7, coreColor, {
      glow: true,
      glowAlpha: 0.78,
    });

    // 6. Shockwave pulses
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

    // 7. Photon orb & ribbon trail (visible while shooting or on climax)
    if (this.phase === "shooting" || this.complete) {
      const orbPos = this.spiralPoint(this.orbTheta);
      const orbCol = this.complete ? { r: 255, g: 228, b: 120 } : rd.orbColor;
      drawRibbonTrail(ctx, this.trail, orbCol, 18, 0.65);
      drawGlossySphere(ctx, orbPos.x, orbPos.y, 17, orbCol, { glow: true, glowAlpha: 0.88 });
    }

    // 8. Shattered crystal shards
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

    // 9. Live Launch Speed badge + round indicator cleanly above the spiral
    const badgeY = cy - (this.rCore + this.b * this.thetaStart + this.trackWidth * 0.5) - 54;
    ctx.save();
    ctx.font = '800 34px "JetBrains Mono", monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const label = `SPEED: ${rd.labelSpeed.toLocaleString("en-US")}`;
    const pillW = 340;
    const pillH = 56;
    ctx.fillStyle = "rgba(10, 14, 26, 0.88)";
    ctx.strokeStyle = rgba(rd.orbColor, 0.75);
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.roundRect(-pillW * 0.5, badgeY - pillH * 0.5, pillW, pillH, 999);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#F8FAFC";
    ctx.fillText(label, 0, badgeY + 1);
    ctx.restore();
  }

  getSnapshot(): SceneSnapshot {
    const rd = this.rounds[this.roundIndex]!;
    const fill = this.complete ? 1 : Math.min(0.99, this.bestBroken / this.totalPanes);
    return {
      fillRatio: fill,
      count: this.bestBroken,
      metricLabel: this.complete
        ? `SPEED ${rd.labelSpeed.toLocaleString("en-US")} · ALL ${this.totalPanes} BROKEN!`
        : `SHOT ${this.roundIndex + 1}/${this.rounds.length} · ${this.currentBroken}/${this.totalPanes} WALLS`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
