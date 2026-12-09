import { theme } from "../render/channel-theme.js";
import { drawStudioBackdrop } from "../render/shaders-2d.js";
import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";

const TAU = 2 * Math.PI;

export interface SurfacePoint {
  x: number;
  y: number;
  z: number;
  /** Position on the shape's color ramp, in [0,1]. */
  tint: number;
}

export interface OpticalShape {
  id: string;
  title: string;
  hook: string;
  cue: string;
  palette: readonly string[];
  /** Return normalized model-space coordinates for a UV sample, or null for a cutout. */
  sample?: (u: number, v: number) => SurfacePoint | null;
  /** An existing 3D point cloud can be used directly instead of a UV map. */
  points?: readonly SurfacePoint[];
  outlines?: readonly ((t: number) => SurfacePoint)[];
  scale: number;
  yaw: number;
  tilt: number;
}

function sphere(u: number, v: number): SurfacePoint {
  // Uniform height sampling gives equal-area patches on a sphere.
  const height = -1 + 1.55 * v;
  const rim = Math.sqrt(1 - height * height);
  const x = rim * Math.cos(TAU * u);
  const lean = 0.98;
  return {
    x: x * Math.cos(lean) + height * Math.sin(lean),
    y: x * Math.sin(lean) - height * Math.cos(lean),
    z: rim * Math.sin(TAU * u),
    tint: Math.pow(v, 4),
  };
}

export const HOLLOW_SPHERE: OpticalShape = {
  id: "hollow-sphere",
  title: "The Hollow Sphere",
  hook: "Can you reverse the spin?",
  cue: "Follow the open rim",
  palette: [theme.lilac, "#857CEA", theme.cyan, "#C5FFF6"],
  sample: sphere,
  outlines: [(u) => sphere(u, 1)],
  scale: 372,
  yaw: 0.97,
  tilt: 0.08,
};

function ribbon(u: number, v: number): SurfacePoint {
  const t = TAU * u;
  const offset = 0.24 * (2 * v - 1);
  const dx = 1.16 * Math.cos(2 * t);
  const dy = 0.96 * Math.cos(t);
  const length = Math.hypot(dx, dy);
  const twist = 0.75 * Math.sin(t) + 0.28;
  return {
    x: 0.58 * Math.sin(2 * t) + offset * Math.cos(twist) * dy / length,
    y: 0.96 * Math.sin(t) - offset * Math.cos(twist) * dx / length,
    z: 0.64 * Math.cos(t) + offset * Math.sin(twist),
    tint: 0.5 + 0.5 * Math.sin(t + 0.35),
  };
}

export const FOLDED_RIBBON: OpticalShape = {
  id: "folded-rainbow-ribbon",
  title: "The Folded Rainbow Ribbon",
  hook: "Which fold is in front?",
  cue: "Follow the crossing",
  palette: [theme.coral, "#FFD784", "#A5EEA7", theme.cyan, theme.lilac, "#FB9ED7"],
  sample: ribbon,
  outlines: [(u) => ribbon(u, 0), (u) => ribbon(u, 1)],
  scale: 395,
  yaw: 0.24,
  tilt: -0.12,
};

function paletteColor(colors: readonly string[], fraction: number): string {
  const position = fraction * (colors.length - 1);
  const i = Math.floor(position);
  const a = colors[i]!;
  const b = colors[Math.min(i + 1, colors.length - 1)]!;
  const channels = [1, 3, 5].map((offset) => {
    const left = parseInt(a.slice(offset, offset + 2), 16);
    const right = parseInt(b.slice(offset, offset + 2), 16);
    return Math.round(left + (right - left) * (position - i));
  });
  return `rgb(${channels.join(",")})`;
}

/** Stable surface samples, orthographic rotation, and equal front/back brightness
 * preserve the ambiguous depth cue across all optical shapes. */
export class OpticalSurfaceScene implements MotionScene {
  readonly id: string;
  readonly title: string;
  readonly defaultHook: string;
  readonly accentColor = theme.cyan;
  readonly defaultAudio = {mode: "midi-note" as const, instrument: "kalimba" as const};
  private ctx!: SceneContext;
  private groups: SurfacePoint[][] = [];
  private edges: SurfacePoint[][] = [];
  private colors: string[] = [];
  private pointCount = 0;
  readonly loopPeriodSec = 12;
  private period = this.loopPeriodSec;
  private t = 0;
  private lastBeat = -1;

  constructor(private readonly shape: OpticalShape) {
    this.id = shape.id;
    this.title = shape.title;
    this.defaultHook = shape.hook;
  }

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    this.t = 0;
    this.lastBeat = -1;
    this.period = Number(ctx.config.sceneParams.periodSec ?? Math.min(this.loopPeriodSec, ctx.config.maxDurationSec));
    if (!(this.period > 0 && Number.isFinite(this.period))) throw new Error("Expected a positive rotation period");
    this.groups = Array.from({length: 32}, () => []);
    this.colors = this.groups.map((_, i) => paletteColor(this.shape.palette, i / 31));
    const points: SurfacePoint[] = [...(this.shape.points ?? [])];
    if (this.shape.sample) {
      // Stratification preserves a uniform texture while jitter avoids moiré.
      for (let row = 0; row < 45; row++) {
        for (let column = 0; column < 112; column++) {
          const point = this.shape.sample((column + ctx.rng.next()) / 112, (row + ctx.rng.next()) / 45);
          if (point) points.push(point);
        }
      }
    }
    if (points.length === 0) throw new Error("Optical shape needs sampled geometry or a point cloud");
    this.pointCount = points.length;
    for (const point of points) {
      const band = Math.round(Math.min(1, Math.max(0, point.tint)) * 31);
      this.groups[band]!.push(point);
    }
    this.edges = (this.shape.outlines ?? []).map((edge) => Array.from({length: 241}, (_, i) => edge(i / 240)));
  }

  step(_dt: number, simTime: number): void {
    this.t = simTime;
    const beat = Math.floor(simTime / this.period * 12);
    if (beat !== this.lastBeat && beat < 12) {
      this.ctx.emitAudio({timeSec: simTime, kind: "melody", pan: 0.25 * Math.sin(beat * TAU / 12),
        velocity: beat % 3 === 0 ? 0.64 : 0.42, durationSec: 0.42,
        midiNote: [62, 69, 73, 76, 73, 69, 66, 69, 74, 73, 69, 66][beat]!});
      this.lastBeat = beat;
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0], simTime: number): void {
    drawStudioBackdrop(gfx, theme.cyan);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight);
    const ctx = gfx.raw;
    const yaw = TAU * simTime / this.period + this.shape.yaw;
    const scale = this.shape.scale;
    const xx = Math.cos(yaw) * scale;
    const xz = Math.sin(yaw) * scale;
    const yy = Math.cos(this.shape.tilt) * scale;
    const yx = Math.sin(this.shape.tilt) * xz;
    const yz = -Math.sin(this.shape.tilt) * xx;
    ctx.save();
    ctx.globalAlpha = 0.88;
    const radius = 1.92;
    for (let i = 0; i < this.groups.length; i++) {
      ctx.beginPath();
      ctx.fillStyle = this.colors[i]!;
      for (const p of this.groups[i]!) {
        const x = p.x * xx + p.z * xz;
        const y = p.x * yx + p.y * yy + p.z * yz;
        ctx.moveTo(x + radius, y);
        ctx.arc(x, y, radius, 0, TAU);
      }
      ctx.fill();
    }
    ctx.strokeStyle = theme.ink;
    ctx.lineWidth = 1.75;
    ctx.globalAlpha = 0.84;
    for (const edge of this.edges) {
      ctx.beginPath();
      for (let i = 0; i < edge.length; i++) {
        const p = edge[i]!;
        const x = p.x * xx + p.z * xz;
        const y = p.x * yx + p.y * yy + p.z * yz;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  getSnapshot(): SceneSnapshot {
    const progress = Math.min(1, this.t / this.period);
    return {fillRatio: progress, count: this.pointCount, metricLabel: this.shape.cue,
      isComplete: progress >= 1, climaxReached: progress >= 1};
  }
}
