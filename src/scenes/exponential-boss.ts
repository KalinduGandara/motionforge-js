import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import { resolveSceneParams, type SceneParamsOf } from "./params.js";
import {
  drawGlossySphere,
  drawRibbonTrail,
  drawStudioBackdrop,
  lighten,
  rgba,
  type RgbColor,
} from "../render/shaders-2d.js";

interface DamagePopup {
  x: number;
  y: number;
  vy: number;
  text: string;
  life: number;
  maxLife: number;
  isBig: boolean;
}

interface ImpactShard {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  life: number;
  maxLife: number;
  color: RgbColor;
}

interface CrackLine {
  angle: number;
  lengthFrac: number;
  branchAngle: number;
}

const HP_VALUES = { million: 1_000_000, billion: 1_000_000_000, trillion: 1_000_000_000_000 } as const;

function formatCompact(n: number): string {
  if (n >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return Math.round(n).toLocaleString("en-US");
  return String(Math.round(n));
}

/**
 * 2^n vs. Shrinking Trillion (Luminous Kinetic Atelier):
 * An electric-sapphire striker orb (damage = 2^n) ricochets inside an obsidian
 * glass reactor against a molten-ruby 1,000,000,000,000 HP Core. Every hit doubles
 * damage AND shrinks the core, making each final hit a nail-biting clutch shot.
 */
export class ExponentialBossScene implements MotionScene {
  readonly id = "exponential-boss";
  readonly title: string;
  readonly defaultHook: string;
  readonly accentColor = "#F59E0B";
  readonly defaultAudio = {
    mode: "stem-slice" as const,
    midiTrack: "moonlight-sonata",
    instrument: "felt-piano" as const,
    foleyKit: "soft-thud" as const,
  };

  private ctx!: SceneContext;
  private readonly p: SceneParamsOf<"exponential-boss">;
  private readonly initialHp: number;
  /** Hits that always kill: sum_{k=0..n-1} 2^k = 2^n - 1 >= hp (40 for a trillion). */
  private readonly maxHits: number;
  /** "TRILLION", "BILLION" or "MILLION". */
  private readonly hpWord: string;

  private boxHalf = 370;
  private stageOffsetY = -65;

  private bossPos = { x: -90, y: -90 };
  private bossVel = { x: 115, y: 92 };
  private bossR = 148;
  private bossHp = 1_000_000_000_000;

  private strikerPos = { x: 150, y: 120 };
  private strikerVel = { x: -540, y: -430 };
  private strikerR = 30;

  private hitCount = 0;
  private lastDamage = 0;
  private hitCooldown = 0;
  private sinceHit = 0;
  private elapsed = 0;
  private flash = 0;
  private shake = 0;
  private complete = false;

  private trail: Array<{ x: number; y: number }> = [];
  private popups: DamagePopup[] = [];
  private shards: ImpactShard[] = [];
  private cracks: CrackLine[] = [];
  private tick = 0;

  constructor(params: Record<string, unknown> = {}) {
    this.p = resolveSceneParams(this.id, params) as SceneParamsOf<"exponential-boss">;
    this.initialHp = HP_VALUES[this.p.hp];
    this.maxHits = Math.ceil(Math.log2(this.initialHp + 1));
    this.hpWord = this.p.hp.toUpperCase();
    const cap = this.p.hp.charAt(0).toUpperCase() + this.p.hp.slice(1);
    this.title = `2ⁿ vs. Shrinking ${cap}`;
    this.defaultHook = `Can **2ⁿ** shatter a shrinking **${this.hpWord}**?`;
  }

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    const isPortrait = ctx.viewHeight > ctx.viewWidth;
    this.boxHalf = isPortrait ? 385 : 370;
    this.stageOffsetY = isPortrait ? -65 : 0;

    this.bossHp = this.initialHp;
    this.bossR = 148;
    this.hitCount = 0;
    this.lastDamage = 0;
    this.hitCooldown = 0;
    this.sinceHit = 0;
    this.elapsed = 0;
    this.flash = 0;
    this.shake = 0;
    this.complete = false;
    this.trail = [];
    this.popups = [];
    this.shards = [];
    this.cracks = [];
    this.tick = 0;

    this.bossPos = {
      x: ctx.rng.range(-120, -60),
      y: ctx.rng.range(-120, -60),
    };
    const bAng = ctx.rng.range(0, Math.PI * 2);
    this.bossVel = { x: Math.cos(bAng) * 140, y: Math.sin(bAng) * 140 };

    this.strikerPos = {
      x: ctx.rng.range(110, 190),
      y: ctx.rng.range(110, 190),
    };
    const sAng = Math.atan2(this.bossPos.y - this.strikerPos.y, this.bossPos.x - this.strikerPos.x) + ctx.rng.range(-0.22, 0.22);
    this.strikerVel = { x: Math.cos(sAng) * this.p.strikerSpeed, y: Math.sin(sAng) * this.p.strikerSpeed };
  }

  step(dt: number, simTime: number): void {
    this.flash = Math.max(0, this.flash - dt * 3.2);
    this.shake = Math.max(0, this.shake - dt * 28);
    this.hitCooldown = Math.max(0, this.hitCooldown - dt);

    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i]!;
      p.life -= dt;
      if (p.life <= 0) {
        this.popups.splice(i, 1);
        continue;
      }
      p.y += p.vy * dt;
    }

    for (let i = this.shards.length - 1; i >= 0; i--) {
      const s = this.shards[i]!;
      s.life -= dt;
      if (s.life <= 0) {
        this.shards.splice(i, 1);
        continue;
      }
      s.vy += 280 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
    }

    if (this.complete) return;
    this.tick += 1;
    this.elapsed = simTime;
    this.sinceHit += dt;

    // Normalize striker speed so kinetic energy scales thrillingly with n
    const targetStrikerSpd = 1240 + this.hitCount * 26;
    const curSpd = Math.hypot(this.strikerVel.x, this.strikerVel.y) || 1;
    const blend = Math.min(1, dt * 6);
    const nextSpd = curSpd + (targetStrikerSpd - curSpd) * blend;
    this.strikerVel.x = (this.strikerVel.x / curSpd) * nextSpd;
    this.strikerVel.y = (this.strikerVel.y / curSpd) * nextSpd;

    // Move striker and boss
    this.strikerPos.x += this.strikerVel.x * dt;
    this.strikerPos.y += this.strikerVel.y * dt;
    this.bossPos.x += this.bossVel.x * dt;
    this.bossPos.y += this.bossVel.y * dt;

    // Chamber wall reflections for striker (with subtle billiard bank-aim toward shrinking core)
    const sLim = this.boxHalf - this.strikerR - 4;
    let wallHit = false;
    if (this.strikerPos.x > sLim) {
      this.strikerPos.x = sLim;
      this.strikerVel.x = -Math.abs(this.strikerVel.x);
      wallHit = true;
    } else if (this.strikerPos.x < -sLim) {
      this.strikerPos.x = -sLim;
      this.strikerVel.x = Math.abs(this.strikerVel.x);
      wallHit = true;
    }
    if (this.strikerPos.y > sLim) {
      this.strikerPos.y = sLim;
      this.strikerVel.y = -Math.abs(this.strikerVel.y);
      wallHit = true;
    } else if (this.strikerPos.y < -sLim) {
      this.strikerPos.y = -sLim;
      this.strikerVel.y = Math.abs(this.strikerVel.y);
      wallHit = true;
    }

    if (wallHit) {
      const dx = this.bossPos.x - this.strikerPos.x;
      const dy = this.bossPos.y - this.strikerPos.y;
      const dist = Math.hypot(dx, dy) || 1;
      const sp = Math.hypot(this.strikerVel.x, this.strikerVel.y) || 1;
      // Stronger bank-shot precision as the core shrinks so final hits are dramatic & reliable
      const aimWeight = Math.min(0.85, 0.35 + (this.sinceHit > 0.35 ? 0.35 : 0) + (this.hitCount / this.maxHits) * 0.25);
      const vx = (this.strikerVel.x / sp) * (1 - aimWeight) + (dx / dist) * aimWeight;
      const vy = (this.strikerVel.y / sp) * (1 - aimWeight) + (dy / dist) * aimWeight;
      const vn = Math.hypot(vx, vy) || 1;
      this.strikerVel.x = (vx / vn) * sp;
      this.strikerVel.y = (vy / vn) * sp;
    }

    // Chamber wall reflections for boss
    const bLim = this.boxHalf - this.bossR - 6;
    if (this.bossPos.x > bLim) {
      this.bossPos.x = bLim;
      this.bossVel.x = -Math.abs(this.bossVel.x);
    } else if (this.bossPos.x < -bLim) {
      this.bossPos.x = -bLim;
      this.bossVel.x = Math.abs(this.bossVel.x);
    }
    if (this.bossPos.y > bLim) {
      this.bossPos.y = bLim;
      this.bossVel.y = -Math.abs(this.bossVel.y);
    } else if (this.bossPos.y < -bLim) {
      this.bossPos.y = -bLim;
      this.bossVel.y = Math.abs(this.bossVel.y);
    }

    // Check striker <-> boss collision
    const dx = this.strikerPos.x - this.bossPos.x;
    const dy = this.strikerPos.y - this.bossPos.y;
    const dist = Math.hypot(dx, dy);
    const minDist = this.strikerR + this.bossR;

    if (dist < minDist && this.hitCooldown <= 0) {
      const nx = dx / (dist || 1);
      const ny = dy / (dist || 1);
      const overlap = minDist - dist + 2;
      this.strikerPos.x += nx * overlap;
      this.strikerPos.y += ny * overlap;

      // Reflect striker cleanly with slight angular jitter so trajectories never loop flatly
      const rvx = this.strikerVel.x - this.bossVel.x;
      const rvy = this.strikerVel.y - this.bossVel.y;
      const vn = rvx * nx + rvy * ny;
      if (vn < 0) {
        this.strikerVel.x -= 2 * vn * nx;
        this.strikerVel.y -= 2 * vn * ny;
        // Rotate striker velocity slightly for rich billiard variety
        const jitter = this.ctx.rng.range(-0.22, 0.22);
        const c = Math.cos(jitter);
        const s = Math.sin(jitter);
        const vx = this.strikerVel.x * c - this.strikerVel.y * s;
        const vy = this.strikerVel.x * s + this.strikerVel.y * c;
        this.strikerVel.x = vx;
        this.strikerVel.y = vy;
      }

      // Boss recoils gently away from impact
      const bossSpeed = 120 + this.hitCount * 3;
      const recoilAng = Math.atan2(-ny, -nx) + this.ctx.rng.range(-0.35, 0.35);
      this.bossVel.x = Math.cos(recoilAng) * bossSpeed;
      this.bossVel.y = Math.sin(recoilAng) * bossSpeed;

      // Apply exponential 2^n damage!
      const dmg = Math.pow(2, this.hitCount);
      this.hitCount += 1;
      this.lastDamage = dmg;
      this.bossHp = Math.max(0, this.bossHp - dmg);
      this.hitCooldown = 0.085;
      this.sinceHit = 0;

      // Shrink the Trillion core on every hit!
      const frac = Math.min(1, this.hitCount / this.maxHits);
      this.bossR = Math.max(30, 148 * (1 - 0.78 * frac));
      this.flash = Math.min(1, 0.35 + frac * 0.65);
      this.shake = 4 + frac * 12;

      // Add fracture crack on core
      if (this.cracks.length < 18) {
        this.cracks.push({
          angle: Math.atan2(ny, nx) + this.ctx.rng.range(-0.3, 0.3),
          lengthFrac: this.ctx.rng.range(0.45, 0.92),
          branchAngle: this.ctx.rng.range(-0.6, 0.6),
        });
      }

      // Floating damage popup
      const impactX = this.bossPos.x + nx * this.bossR;
      const impactY = this.bossPos.y + ny * this.bossR;
      this.popups.push({
        x: impactX,
        y: impactY - 12,
        vy: -95,
        text: `-${formatCompact(dmg)}`,
        life: 0.75,
        maxLife: 0.75,
        isBig: this.hitCount >= 30,
      });

      // Sparks
      for (let k = 0; k < (this.hitCount >= 35 ? 14 : 8); k++) {
        const a = Math.atan2(ny, nx) + this.ctx.rng.range(-1.1, 1.1);
        const sp = this.ctx.rng.range(120, 360);
        const life = this.ctx.rng.range(0.26, 0.58);
        this.shards.push({
          x: impactX,
          y: impactY,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp,
          size: this.ctx.rng.range(3.5, 7),
          life,
          maxLife: life,
          color: k % 2 === 0 ? { r: 251, g: 191, b: 36 } : { r: 56, g: 189, b: 248 },
        });
      }

      const pan = Math.max(-0.8, Math.min(0.8, impactX / this.boxHalf));
      this.ctx.emitAudio({
        timeSec: simTime,
        kind: "melody",
        velocity: 0.65 + frac * 0.32,
        pan,
      });
      this.ctx.emitAudio({
        timeSec: simTime,
        kind: "foley",
        kit: "soft-thud",
        velocity: 0.55 + frac * 0.38,
        pan,
      });

      if (this.bossHp <= 0) {
        this.complete = true;
        this.flash = 1.0;
        this.shake = 18;
        for (let k = 0; k < 64; k++) {
          const a = (k / 64) * Math.PI * 2 + this.ctx.rng.range(-0.08, 0.08);
          const sp = this.ctx.rng.range(180, 620);
          const life = this.ctx.rng.range(0.55, 1.15);
          this.shards.push({
            x: this.bossPos.x,
            y: this.bossPos.y,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp,
            size: this.ctx.rng.range(5, 12),
            life,
            maxLife: life,
            color: k % 3 === 0 ? { r: 254, g: 240, b: 138 } : { r: 239, g: 68, b: 68 },
          });
        }
        this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.98, pan: 0 });
      }
    }

    if (this.tick % 2 === 0) {
      this.trail.push({ x: this.strikerPos.x, y: this.strikerPos.y });
      if (this.trail.length > 20) this.trail.shift();
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    drawStudioBackdrop(gfx, this.accentColor, this.complete ? 1 : this.flash * 0.45);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;

    const sx = this.shake > 0 ? Math.sin(this.elapsed * 95) * this.shake : 0;
    const sy = this.shake > 0 ? Math.cos(this.elapsed * 110) * this.shake : 0;

    ctx.save();
    ctx.translate(sx, this.stageOffsetY + sy);

    const half = this.boxHalf;

    // 1. Sleek Obsidian Reactor Chamber + subtle precision grid
    ctx.fillStyle = "rgba(8, 12, 24, 0.86)";
    ctx.beginPath();
    ctx.roundRect(-half, -half, half * 2, half * 2, 22);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(-half, -half, half * 2, half * 2, 22);
    ctx.clip();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
    ctx.lineWidth = 1.5;
    const gridStep = half / 4;
    for (let g = -half + gridStep; g < half; g += gridStep) {
      ctx.beginPath();
      ctx.moveTo(g, -half);
      ctx.lineTo(g, half);
      ctx.moveTo(-half, g);
      ctx.lineTo(half, g);
      ctx.stroke();
    }
    ctx.restore();

    // Glowing chamber perimeter
    ctx.save();
    ctx.shadowColor = this.complete ? "#FEF08A" : this.accentColor;
    ctx.shadowBlur = 18;
    ctx.strokeStyle = this.complete ? "#FEF08A" : "#E2E8F0";
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.roundRect(-half, -half, half * 2, half * 2, 22);
    ctx.stroke();
    ctx.restore();

    // 2. Molten-Ruby Trillion Core Sphere (with live fracture cracks)
    if (!this.complete) {
      const heat = this.hitCount / this.maxHits;
      const bossCol: RgbColor = {
        r: Math.min(255, Math.round(195 + heat * 60)),
        g: Math.round(32 + heat * 90),
        b: Math.round(48 - heat * 20),
      };
      drawGlossySphere(ctx, this.bossPos.x, this.bossPos.y, this.bossR, bossCol, {
        glow: true,
        glowAlpha: 0.65 + heat * 0.3,
      });

      // Glowing magma fracture cracks
      if (this.cracks.length > 0) {
        ctx.save();
        ctx.strokeStyle = "rgba(254, 240, 138, 0.85)";
        ctx.lineWidth = 2.2;
        ctx.lineCap = "round";
        for (const c of this.cracks) {
          const x0 = this.bossPos.x + Math.cos(c.angle) * this.bossR * 0.96;
          const y0 = this.bossPos.y + Math.sin(c.angle) * this.bossR * 0.96;
          const xm = this.bossPos.x + Math.cos(c.angle + 0.15) * this.bossR * (1 - c.lengthFrac * 0.55);
          const ym = this.bossPos.y + Math.sin(c.angle + 0.15) * this.bossR * (1 - c.lengthFrac * 0.55);
          const x1 = this.bossPos.x + Math.cos(c.angle + c.branchAngle) * this.bossR * (1 - c.lengthFrac);
          const y1 = this.bossPos.y + Math.sin(c.angle + c.branchAngle) * this.bossR * (1 - c.lengthFrac);
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(xm, ym);
          ctx.lineTo(x1, y1);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Boss label & exact live HP inside/above sphere
      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const labelScale = Math.max(0.58, this.bossR / 148);
      if (this.bossR >= 74) {
        ctx.font = `800 ${Math.round(34 * labelScale)}px "Outfit", sans-serif`;
        ctx.fillStyle = "#FFFFFF";
        ctx.fillText(this.hpWord, this.bossPos.x, this.bossPos.y - 16 * labelScale);

        ctx.font = `700 ${Math.round(18 * labelScale)}px "JetBrains Mono", monospace`;
        ctx.fillStyle = "#FEF08A";
        ctx.fillText(Math.round(this.bossHp).toLocaleString("en-US"), this.bossPos.x, this.bossPos.y + 18 * labelScale);
      } else {
        // When shrunk small, float crisp HP callout right above the tiny core
        ctx.font = '700 22px "JetBrains Mono", monospace';
        ctx.fillStyle = "#FEF08A";
        ctx.fillText(formatCompact(this.bossHp), this.bossPos.x, this.bossPos.y - this.bossR - 20);
      }
      ctx.restore();
    } else {
      // Shattered victory stamp inside chamber
      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = '800 54px "Outfit", sans-serif';
      ctx.fillStyle = "#FEF08A";
      ctx.shadowColor = "#F59E0B";
      ctx.shadowBlur = 24;
      ctx.fillText("SHATTERED!", 0, -18);
      ctx.font = '700 28px "JetBrains Mono", monospace';
      ctx.fillStyle = "#F8FAFC";
      ctx.shadowBlur = 0;
      ctx.fillText(`2^${this.hitCount} DESTROYED 1 ${this.hpWord}`, 0, 38);
      ctx.restore();
    }

    // 3. Electric-Sapphire 2^n Striker Orb + Ribbon Trail
    const strikerCol: RgbColor = { r: 56, g: 189, b: 248 };
    drawRibbonTrail(ctx, this.trail, strikerCol, 22, 0.65);
    drawGlossySphere(ctx, this.strikerPos.x, this.strikerPos.y, this.strikerR, strikerCol, {
      glow: true,
      glowAlpha: 0.85,
    });
    ctx.save();
    ctx.font = '800 24px "Outfit", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#FFFFFF";
    ctx.fillText("2ⁿ", this.strikerPos.x, this.strikerPos.y + 1);
    ctx.restore();

    // 4. Impact shards
    for (const s of this.shards) {
      const a = Math.max(0, s.life / s.maxLife);
      ctx.save();
      ctx.fillStyle = rgba(lighten(s.color, 0.25), a);
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 5. Floating damage popups
    for (const p of this.popups) {
      const a = Math.max(0, p.life / p.maxLife);
      ctx.save();
      ctx.font = `800 ${p.isBig ? 34 : 26}px "JetBrains Mono", monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = p.isBig ? `rgba(254, 240, 138, ${a})` : `rgba(52, 211, 153, ${a})`;
      ctx.fillText(p.text, p.x, p.y);
      ctx.restore();
    }

    // 6. Clean top telemetry strip inside chamber header
    ctx.save();
    ctx.font = '700 22px "JetBrains Mono", monospace';
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = "rgba(148, 163, 184, 0.85)";
    ctx.fillText(`HIT #${this.hitCount}`, -half + 24, -half + 20);

    ctx.textAlign = "right";
    ctx.fillStyle = this.lastDamage > 0 ? "#34D399" : "rgba(148, 163, 184, 0.85)";
    ctx.fillText(
      this.lastDamage > 0 ? `LAST HIT ${formatCompact(this.lastDamage)}` : "NEXT HIT 1",
      half - 24,
      -half + 20
    );
    ctx.restore();

    ctx.restore();
  }

  getSnapshot(): SceneSnapshot {
    // Use hit progression for smooth fill bar (since 2^n is exponential in final 3 hits!)
    const fill = this.complete ? 1 : Math.min(0.99, this.hitCount / this.maxHits);
    return {
      fillRatio: fill,
      count: this.hitCount,
      metricLabel: this.complete
        ? `0 HP · DESTROYED IN ${this.hitCount} HITS`
        : `HIT #${this.hitCount} · HP ${formatCompact(this.bossHp)}`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
