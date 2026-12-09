import { theme } from "../render/channel-theme.js";
import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";

const TAU = Math.PI * 2;
const TEETH = 12;
const AXLE_X = 133;
const AXLE_Y = -174;
const TOOTH_TIP = 126;
const TOOTH_ROOT = 97;
const RADIUS = 23;
const FLOOR = 314;
const WALL = RADIUS * 9;
const ROW_PITCH = RADIUS * Math.sqrt(3);
const LIP = FLOOR - 2 * RADIUS - ROW_PITCH * 8;
const CATCH_TIME = 0.98;
const CONTACT = 0.5;

interface Drop { x: number; y: number; release: number }

// A staggered close packing determines how many same-size marbles fit the tray.
function buildDrops(): { drops: Drop[]; cycles: number[] } {
  const destinations: Array<{ x: number; y: number }> = [];
  for (let row = 0; row < 9; row++) {
    const columns = 9 - row % 2;
    for (let col = 0; col < columns; col++) {
      const zigzag = row % 2 ? columns - 1 - col : col;
      destinations.push({
        x: (zigzag - (columns - 1) / 2) * RADIUS * 2,
        y: FLOOR - RADIUS - row * ROW_PITCH,
      });
    }
  }
  const cycles = [0.62];
  const drops: Drop[] = [];
  for (let i = 0; i < destinations.length - 1; i++) {
    const duration = 0.205 + 1.65 * Math.exp(-i / 2.6);
    const start = cycles[i]!;
    const release = start + duration * CONTACT;
    drops.push({ ...destinations[i]!, release });
    cycles.push(start + duration);
    // The final pinch lets both daughters fall; no marble is left in the press.
    if (i === destinations.length - 2) drops.push({ ...destinations[i + 1]!, release });
  }
  return { drops, cycles };
}

const { drops, cycles } = buildDrops();
const ending = drops[drops.length - 1]!.release + CATCH_TIME;
const smooth = (x: number) => x * x * (3 - 2 * x);
const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));

function disk(c: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.fillStyle = color;
  c.fill();
}

function drawPinion(c: CanvasRenderingContext2D, x: number, rotation: number) {
  c.save();
  c.translate(x, AXLE_Y);
  c.rotate(rotation);
  c.beginPath();
  for (let i = 0; i < TEETH; i++) {
    for (const [phase, radius] of [[-0.50, TOOTH_ROOT], [-0.32, TOOTH_ROOT], [-0.12, TOOTH_TIP], [0.12, TOOTH_TIP], [0.32, TOOTH_ROOT]] as const) {
      const angle = (i + phase) * TAU / TEETH;
      const px = radius * Math.cos(angle), py = radius * Math.sin(angle);
      if (i === 0 && phase === -0.50) c.moveTo(px, py);
      else c.lineTo(px, py);
    }
  }
  c.closePath();
  c.lineJoin = "round";
  c.fillStyle = "#254657";
  c.fill();
  c.lineWidth = 2.6;
  c.strokeStyle = theme.cyan;
  c.stroke();
  disk(c, 0, 0, 78, "#152C3D");
  for (let i = 0; i < 6; i++) {
    const a = i * TAU / 6;
    disk(c, 54 * Math.cos(a), 54 * Math.sin(a), 12, theme.bg);
  }
  disk(c, 0, 0, 29, "#396476");
  disk(c, 0, 0, 18, theme.bg);
  disk(c, 0, 0, 8, theme.cyan);
  disk(c, 87, 0, 3.5, theme.ink);
  c.restore();
}

function marble(c: CanvasRenderingContext2D, x: number, y: number, color: string, sx = 1, sy = 1) {
  c.save();
  c.translate(x, y);
  c.scale(sx, sy);
  disk(c, 0, 0, RADIUS, "#273645");
  disk(c, -0.2, -1.2, RADIUS - 1.3, color);
  c.beginPath();
  c.arc(-1, -1, RADIUS * 0.73, 3.52, 4.56);
  c.lineWidth = 2.4;
  c.lineCap = "round";
  c.strokeStyle = "rgba(255,255,255,0.75)";
  c.stroke();
  c.restore();
}

export class GearPinchScene implements MotionScene {
  readonly id = "gear-pinch";
  readonly title = "The Pinch Press";
  readonly defaultHook = "One pinch makes two";
  readonly accentColor = theme.cyan;
  readonly defaultAudio = { mode: "midi-note" as const, instrument: "wooden-marimba" as const, foleyKit: "felt-pop" as const };
  private ctx!: SceneContext;
  private t = 0;
  private released = 0;
  private landed = 0;
  private cycle = 0;
  private complete = false;

  setup(ctx: SceneContext) {
    this.ctx = ctx;
    this.t = this.released = this.landed = this.cycle = 0;
    this.complete = false;
  }

  step(_dt: number, t: number) {
    this.t = t;
    while (this.released < drops.length && t >= drops[this.released]!.release) {
      const i = this.released++;
      if (i === drops.length - 1) continue;
      this.ctx.emitAudio({ timeSec: drops[i]!.release, kind: "foley", velocity: 0.68, pan: 0 });
      this.ctx.emitAudio({ timeSec: drops[i]!.release, kind: "melody", midiNote: [60, 64, 67, 72, 69, 67, 64, 62][i % 8], velocity: 0.55, pan: drops[i]!.x / WALL * 0.46 });
    }
    while (this.landed < drops.length && t >= drops[this.landed]!.release + CATCH_TIME) this.landed++;
    while (this.cycle < cycles.length - 2 && t >= cycles[this.cycle + 1]!) this.cycle++;
    if (!this.complete && t >= ending) {
      this.complete = true;
      this.ctx.emitAudio({ timeSec: ending, kind: "climax", velocity: 0.78, pan: 0 });
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]) {
    gfx.clear(theme.bg);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, this.ctx.viewHeight > 1080 ? 1.40 : 1.04);
    const c = gfx.raw;
    c.save();
    // The chamber entrance sits just below the two facing roller teeth.
    c.fillStyle = "#102131";
    c.fillRect(-WALL, LIP, WALL * 2, FLOOR - LIP);
    c.lineWidth = 1;
    c.strokeStyle = "#203747";
    for (let row = 0; row < 9; row++) {
      const y = FLOOR - RADIUS - ROW_PITCH * row;
      c.beginPath();
      c.moveTo(-WALL + 1, y);
      c.lineTo(-WALL + 9, y);
      c.moveTo(WALL - 1, y);
      c.lineTo(WALL - 9, y);
      c.stroke();
    }

    const cycleStart = cycles[this.cycle]!;
    const phase = clamp((this.t - cycleStart) / (cycles[this.cycle + 1]! - cycleStart));
    const rotation = (this.cycle + phase - CONTACT) * TAU / TEETH;
    drawPinion(c, -AXLE_X, rotation);
    drawPinion(c, AXLE_X, Math.PI - rotation);

    const palette = [theme.cyan, theme.lilac, theme.coral];
    for (let i = 0; i < this.released; i++) {
      const dest = drops[i]!;
      const u = clamp((this.t - dest.release) / CATCH_TIME);
      // First exit the nip vertically. Fan out in the open headspace before settling.
      const spread = smooth(clamp((u - 0.13) / 0.49));
      const x = dest.x * spread;
      const y = AXLE_Y + 6 + (dest.y - AXLE_Y - 6) * u * u;
      const birth = 0.39 + 0.61 * smooth(clamp(u / 0.18));
      const squish = 1 - 0.14 * Math.max(0, 1 - Math.abs(u - 0.95) / 0.05);
      marble(c, x, y, palette[Math.floor(i / 9) % 3]!, birth / Math.sqrt(squish), birth * squish);
    }

    if (this.released < drops.length) {
      const fall = smooth(clamp(this.t / cycles[0]!));
      const y = AXLE_Y - 150 * (1 - fall);
      // Effective opposing tooth clearance decreases as both tips enter the nip.
      const squeeze = smooth(clamp(1 - Math.abs(phase - CONTACT) / 0.28));
      const sx = 1 - squeeze * 0.68;
      marble(c, 0, y - squeeze * 8, theme.coral, sx, 1 + squeeze * 0.55);
    }

    c.beginPath();
    c.moveTo(-WALL - 2, LIP - 6);
    c.lineTo(-WALL - 2, FLOOR + 2);
    c.lineTo(WALL + 2, FLOOR + 2);
    c.lineTo(WALL + 2, LIP - 6);
    c.lineJoin = "round";
    c.lineCap = "round";
    c.lineWidth = 4;
    c.strokeStyle = theme.cyan;
    c.stroke();
    c.restore();
  }

  getSnapshot(): SceneSnapshot {
    const count = Math.min(drops.length, this.released + 1);
    return {
      count,
      fillRatio: this.landed / drops.length,
      metricLabel: this.complete ? `TRAY FULL · ${count} BALLS` : `${count} ${count === 1 ? "BALL" : "BALLS"}`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
