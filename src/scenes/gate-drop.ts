import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import { resolveSceneParams, type SceneParamsOf } from "./params.js";
import {
  drawGlossySphere,
  drawRibbonTrail,
  drawStudioBackdrop,
  hslToRgb,
  rgba,
} from "../render/shaders-2d.js";

/** Small deterministic RNG so the pre-check and the real run share the same course. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Gate {
  y: number;
  gapHalf: number;
  amp: number;
  omega: number;
  phase: number;
  hue: number;
}

export interface GateCourseParams {
  gates: number;
  spacing: number;
  halfWidth: number;
  ballR: number;
  gravity: number;
}

export interface BounceEvent {
  kind: "bounce" | "pass";
  gate: number;
  x: number;
  speed: number;
}

/** Pure physics of the course: one ball, N stacked bars with a sliding gap each. */
export class GateSim {
  readonly gates: Gate[] = [];
  x = 0;
  y = -60;
  vx: number;
  vy = 0;
  passed = 0;
  time = 0;
  private readonly rnd: () => number;

  constructor(readonly p: GateCourseParams, seed: number) {
    this.rnd = mulberry32(seed);
    for (let i = 0; i < p.gates; i++) {
      const depth = i / Math.max(1, p.gates - 1);
      const gapHalf = 150 - 60 * depth;
      this.gates.push({
        y: (i + 1) * p.spacing,
        gapHalf,
        amp: p.halfWidth - gapHalf - 18,
        omega: (0.7 + this.rnd() * 1.1 + depth * 0.6) * (this.rnd() < 0.5 ? -1 : 1),
        phase: this.rnd() * Math.PI * 2,
        hue: 0.5 + depth * 0.45,
      });
    }
    this.vx = (this.rnd() < 0.5 ? -1 : 1) * (180 + this.rnd() * 120);
  }

  gapX(i: number, t = this.time): number {
    const g = this.gates[i];
    return g.amp * Math.sin(g.omega * t + g.phase);
  }

  get done(): boolean {
    return this.passed >= this.p.gates;
  }

  /** Advance one tick; returns the events of this tick. */
  step(dt: number): BounceEvent[] {
    const ev: BounceEvent[] = [];
    if (this.done) return ev;
    const { ballR, halfWidth, gravity } = this.p;
    this.time += dt;
    this.vy += gravity * dt;
    const prevBottom = this.y + ballR;
    this.x += this.vx * dt;
    this.y += this.vy * dt;

    const wall = halfWidth - ballR;
    if (this.x > wall) {
      this.x = wall;
      this.vx = -Math.abs(this.vx);
    } else if (this.x < -wall) {
      this.x = -wall;
      this.vx = Math.abs(this.vx);
    }

    const g = this.gates[this.passed];
    const bottom = this.y + ballR;
    if (prevBottom <= g.y + 0.5 && bottom >= g.y) {
      const inGap = Math.abs(this.x - this.gapX(this.passed)) < g.gapHalf - ballR * 0.6;
      if (inGap) {
        ev.push({ kind: "pass", gate: this.passed, x: this.x, speed: this.vy });
        this.passed += 1;
      } else {
        const impact = this.vy;
        this.y = g.y - ballR;
        // Lively bounce with a deterministic sideways kick so the ball searches for the gap.
        this.vy = -Math.max(200, impact * 0.5);
        const kick = (this.rnd() - 0.5) * 160;
        let vx = this.vx + kick;
        const s = Math.abs(vx);
        if (s < 150) vx = Math.sign(vx || 1) * 150;
        if (s > 360) vx = Math.sign(vx) * 360;
        this.vx = vx;
        ev.push({ kind: "bounce", gate: this.passed, x: this.x, speed: impact });
      }
    }
    return ev;
  }
}

/** Run a course without drawing; returns finish time or null if not done by `limit`. */
export function preRunCourse(p: GateCourseParams, seed: number, dt: number, limit: number): number | null {
  const sim = new GateSim(p, seed);
  while (sim.time < limit) {
    sim.step(dt);
    if (sim.done) return sim.time;
  }
  return null;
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

/**
 * Gate Drop: one ball falls through N stacked bars. Each bar has a gap that slides left and
 * right. Bars it misses bounce it back up. Can it pass all N gates before the clock runs out?
 */
export class GateDropScene implements MotionScene {
  readonly id = "gate-drop";
  readonly title = "Gate Drop";
  readonly accentColor = "#34D399";
  readonly defaultAudio = {
    // Gate passes play single kalimba notes (midiNote); bounces are foley only.
    mode: "midi-note" as const,
    midiTrack: "gymnopedie-1",
    instrument: "kalimba" as const,
    foleyKit: "wood-knock" as const,
  };

  private readonly gatesN: number;
  private readonly limit: number;
  get defaultHook(): string {
    return `Can 1 ball pass **${this.gatesN} gates** in ${this.limit} seconds?`;
  }

  private ctx!: SceneContext;
  private sim!: GateSim;
  private courseSeed = 0;
  private camY = 0;
  private readonly halfW = 360;
  private readonly arenaTop = -470;
  private readonly arenaBottom = 520;
  private shards: Shard[] = [];
  private trail: Array<{ x: number; y: number }> = [];
  private tick = 0;
  private flash = 0;
  private finished = false;
  private timeUp = false;
  private finishTime = 0;
  private lastFoley = -1;

  constructor(params: Record<string, unknown> = {}) {
    const p = resolveSceneParams(this.id, params) as SceneParamsOf<"gate-drop">;
    this.gatesN = p.gates;
    this.limit = p.limitSec;
  }

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    const params: GateCourseParams = {
      gates: this.gatesN,
      spacing: 190,
      halfWidth: this.halfW,
      ballR: 15,
      gravity: 1500,
    };
    // Pick a course whose real run finishes close to the limit (a near miss), like a seed search.
    const dt = 1 / ctx.config.tickRate;
    const base = Math.floor(ctx.rng.range(0, 2 ** 31));
    const target = this.limit - 1.2;
    let best = { seed: base, score: Infinity };
    for (let k = 0; k < 60; k++) {
      const seed = (base + k * 7919) >>> 0;
      const t = preRunCourse(params, seed, dt, this.limit);
      const score = t === null ? 1e6 : Math.abs(t - target) + (t > this.limit - 0.4 ? 5 : 0);
      if (score < best.score) best = { seed, score };
    }
    this.courseSeed = best.seed;
    this.sim = new GateSim(params, best.seed);
    this.camY = this.sim.y;
  }

  step(dt: number, simTime: number): void {
    this.flash = Math.max(0, this.flash - dt * 3);
    this.shards = this.shards.filter((s) => {
      s.life -= dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vy += 900 * dt;
      return s.life > 0;
    });
    const finishY = this.sim.gates[this.gatesN - 1].y + 150;
    const targetCam = this.finished ? finishY - 120 : this.sim.y + 140;
    this.camY += (targetCam - this.camY) * Math.min(1, dt * 6);
    if (this.finished) {
      // Let the ball drop onto the finish line and rest there.
      const rest = finishY - 30 - this.sim.p.ballR;
      if (this.sim.y < rest) {
        this.sim.vy += this.sim.p.gravity * dt;
        this.sim.y = Math.min(rest, this.sim.y + this.sim.vy * dt);
        this.sim.x += this.sim.vx * 0.3 * dt;
        if (this.sim.y >= rest) {
          this.ctx.emitAudio({ timeSec: simTime, kind: "foley", kit: "soft-thud", velocity: 0.7, pan: 0 });
        }
      }
      return;
    }
    if (this.timeUp) return;

    this.tick += 1;
    const events = this.sim.step(dt);
    const pan = Math.max(-0.8, Math.min(0.8, this.sim.x / 400));
    for (const e of events) {
      if (e.kind === "pass") {
        this.flash = 0.7;
        const g = this.sim.gates[e.gate];
        for (let k = 0; k < 14; k++) {
          const a = this.ctx.rng.range(Math.PI * 1.1, Math.PI * 1.9);
          const v = this.ctx.rng.range(140, 380);
          const life = this.ctx.rng.range(0.35, 0.75);
          this.shards.push({ x: e.x, y: g.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life, maxLife: life, hue: g.hue });
        }
        // Gate 1 -> last gate climbs two octaves of the major scale (C4 to C6): tension builds.
        const MAJOR = [0, 2, 4, 5, 7, 9, 11];
        const step = Math.round((e.gate * 14) / Math.max(1, this.gatesN - 1));
        const midiNote = 60 + 12 * Math.floor(step / 7) + MAJOR[step % 7];
        this.ctx.emitAudio({ timeSec: simTime, kind: "melody", velocity: 0.9, pan, midiNote, durationSec: 0.5 });
        this.ctx.emitAudio({ timeSec: simTime, kind: "foley", kit: "felt-pop", velocity: 0.45, pan });
      } else if (simTime - this.lastFoley >= 0.06) {
        this.lastFoley = simTime;
        const vel = Math.max(0.35, Math.min(0.8, e.speed / 1400));
        this.ctx.emitAudio({ timeSec: simTime, kind: "foley", kit: "wood-knock", velocity: vel, pan });
      }
    }
    if (this.sim.done) {
      this.finished = true;
      this.finishTime = this.sim.time;
      this.flash = 1;
      this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.95, pan: 0 });
    } else if (this.sim.time >= this.limit) {
      this.timeUp = true;
      this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.7, pan: 0 });
    }
    if (this.tick % 2 === 0) {
      this.trail.push({ x: this.sim.x, y: this.sim.y });
      if (this.trail.length > 18) this.trail.shift();
    }
  }

  private timeLeft(): number {
    const t = this.finished ? this.finishTime : this.sim.time;
    return Math.max(0, this.limit - t);
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    drawStudioBackdrop(gfx, this.accentColor, this.finished ? 0.8 : this.flash * 0.35);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;
    const hw = this.halfW;
    const top = this.arenaTop;
    const bot = this.arenaBottom;
    const done = this.finished;

    // Arena panel
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 24, 0.88)";
    ctx.beginPath();
    ctx.roundRect(-hw - 12, top, (hw + 12) * 2, bot - top, 22);
    ctx.fill();
    ctx.restore();

    // World content, clipped to the arena and scrolled by the camera
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(-hw - 12, top, (hw + 12) * 2, bot - top, 22);
    ctx.clip();
    const offset = (top + bot) / 2 - this.camY;
    ctx.translate(0, offset);
    const viewTop = this.camY - (bot - top) / 2 - 40;
    const viewBot = this.camY + (bot - top) / 2 + 40;

    for (let i = 0; i < this.sim.gates.length; i++) {
      const g = this.sim.gates[i];
      if (g.y < viewTop || g.y > viewBot) continue;
      const passed = i < this.sim.passed;
      const current = i === this.sim.passed && !done;
      const gx = this.sim.gapX(i);
      const col = hslToRgb(g.hue % 1, 0.85, passed ? 0.35 : 0.6);
      ctx.save();
      ctx.globalAlpha = passed ? 0.28 : current ? 1 : 0.75;
      ctx.shadowColor = rgba(col, 0.9);
      ctx.shadowBlur = current ? 16 : 6;
      ctx.fillStyle = rgba(col, 1);
      const th = 12;
      ctx.beginPath();
      ctx.roundRect(-hw, g.y - th / 2, gx - g.gapHalf + hw, th, 6);
      ctx.roundRect(gx + g.gapHalf, g.y - th / 2, hw - (gx + g.gapHalf), th, 6);
      ctx.fill();
      ctx.restore();
      // Gate number
      ctx.save();
      ctx.globalAlpha = passed ? 0.25 : 0.65;
      ctx.fillStyle = "#E2E8F0";
      ctx.font = '700 20px "Outfit", sans-serif';
      ctx.textAlign = "left";
      ctx.fillText(String(i + 1), -hw + 10, g.y - 14);
      ctx.restore();
    }

    // Finish line under the last gate
    const finishY = this.sim.gates[this.gatesN - 1].y + 150;
    if (finishY > viewTop && finishY < viewBot) {
      ctx.save();
      ctx.strokeStyle = done ? "#FEF08A" : "rgba(254, 240, 138, 0.55)";
      ctx.lineWidth = 4;
      ctx.setLineDash([18, 12]);
      ctx.beginPath();
      ctx.moveTo(-hw, finishY - 30);
      ctx.lineTo(hw, finishY - 30);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = done ? "#FEF08A" : "rgba(254, 240, 138, 0.55)";
      ctx.font = '700 34px "Outfit", sans-serif';
      ctx.textAlign = "center";
      ctx.fillText("FINISH", 0, finishY + 20);
      ctx.restore();
    }

    const ballCol = done ? { r: 255, g: 224, b: 102 } : { r: 240, g: 246, b: 255 };
    drawRibbonTrail(ctx, this.trail, ballCol, 10, 0.5);
    drawGlossySphere(ctx, this.sim.x, this.sim.y, this.sim.p.ballR, ballCol, { glow: true, glowAlpha: 0.6 });

    for (const s of this.shards) {
      const a = Math.max(0, s.life / s.maxLife);
      ctx.fillStyle = rgba(hslToRgb(s.hue % 1, 0.9, 0.7), a);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 3.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Arena border
    ctx.save();
    ctx.shadowColor = done ? "#FEF08A" : this.accentColor;
    ctx.shadowBlur = 18;
    ctx.strokeStyle = done ? "#FEF08A" : "#E2E8F0";
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.roundRect(-hw - 12, top, (hw + 12) * 2, bot - top, 22);
    ctx.stroke();
    ctx.restore();

    // HUD inside the arena: gate count and countdown
    const left = this.timeLeft();
    ctx.save();
    ctx.font = '700 26px "Outfit", sans-serif';
    ctx.textBaseline = "top";
    ctx.fillStyle = "#E2E8F0";
    ctx.textAlign = "left";
    ctx.fillText(`GATE ${Math.min(this.sim.passed + 1, this.gatesN)} / ${this.gatesN}`, -hw + 14, top + 16);
    ctx.textAlign = "right";
    ctx.fillStyle = left < 5 && !done ? "#F87171" : this.accentColor;
    ctx.font = '700 44px "Outfit", sans-serif';
    ctx.fillText(`${left.toFixed(1)}s`, hw - 6, top + 12);
    ctx.restore();

    // Progress bar along the right edge
    const frac = this.sim.passed / this.gatesN;
    ctx.save();
    ctx.fillStyle = "rgba(148, 163, 184, 0.18)";
    ctx.fillRect(hw + 22, top + 80, 8, bot - top - 110);
    ctx.fillStyle = this.accentColor;
    ctx.fillRect(hw + 22, top + 80, 8, (bot - top - 110) * frac);
    ctx.restore();

    if (done || this.timeUp) {
      ctx.save();
      ctx.textAlign = "center";
      ctx.shadowColor = done ? "#FEF08A" : "#F87171";
      ctx.shadowBlur = 20;
      ctx.fillStyle = done ? "#FEF08A" : "#F87171";
      ctx.font = '700 78px "Outfit", sans-serif';
      ctx.fillText(done ? "MADE IT!" : "TIME UP!", 0, top + 200);
      ctx.shadowBlur = 0;
      ctx.fillStyle = "#F8FAFC";
      ctx.font = '700 32px "Outfit", sans-serif';
      ctx.fillText(
        done ? `${this.gatesN} GATES · ${left.toFixed(1)}s TO SPARE` : `STOPPED AT GATE ${this.sim.passed + 1}`,
        0,
        top + 250
      );
      ctx.restore();
    }
  }

  getSnapshot(): SceneSnapshot {
    const fill = this.finished ? 1 : Math.min(0.99, this.sim ? this.sim.passed / this.gatesN : 0);
    const left = this.sim ? this.timeLeft() : this.limit;
    return {
      fillRatio: fill,
      count: this.sim ? this.sim.passed : 0,
      metricLabel: this.finished
        ? `ALL ${this.gatesN} GATES · ${left.toFixed(1)}s LEFT`
        : `GATE ${this.sim ? this.sim.passed : 0} / ${this.gatesN} · ${left.toFixed(1)}s LEFT`,
      isComplete: this.finished || this.timeUp,
      climaxReached: this.finished || this.timeUp,
    };
  }

  /** For tests and the run log. */
  get chosenCourseSeed(): number {
    return this.courseSeed;
  }
}
