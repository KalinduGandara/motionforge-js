import { RapierWorld, type BallBody } from "../physics/rapier-world.js";
import type { Canvas2DLike } from "../render/renderer.js";
import { theme } from "../render/channel-theme.js";
import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import { resolveSceneParams, type SceneParamsOf } from "./params.js";

const cols = 14;
const rows = 22;
const cellW = 24;
const cellH = 17;
const boardW = cols * cellW;
const top = -265;
const floor = 310;
const boardCenters = [-185, 185];

interface Brick { x: number; y: number; row: number; side: number }
interface Flash { x: number; y: number; side: number; time: number }

export class BlockRaceScene implements MotionScene {
  readonly id = "block-race";
  readonly title: string;
  readonly defaultHook: string;
  readonly accentColor = theme.cyan;
  readonly defaultAudio = { mode: "midi-note" as const, instrument: "kalimba" as const };
  private ctx!: SceneContext;
  private world!: RapierWorld;
  private bricks = new Map<number, Brick>();
  private balls: BallBody[] = [];
  private remaining = [rows * cols, rows * cols];
  private flashes: Flash[] = [];
  private round = 0;
  private complete = false;
  private lastTone = -1;
  private readonly p: SceneParamsOf<"block-race">;
  /** "Twenty" for the live 20-ball race, else the number. */
  private readonly rivalName: string;

  constructor(params: Record<string, unknown> = {}) {
    this.p = resolveSceneParams(this.id, params) as SceneParamsOf<"block-race">;
    this.rivalName = this.p.rival === 20 ? "Twenty" : String(this.p.rival);
    this.title = `Doubling vs ${this.rivalName}`;
    this.defaultHook = `Can doubling catch ${this.p.rival}?`;
  }

  async setup(ctx: SceneContext) {
    this.ctx = ctx;
    this.world = await RapierWorld.create(0, 0);
    for (const [side, cx] of boardCenters.entries()) {
      const left = cx - boardW / 2;
      const right = cx + boardW / 2;
      for (const edge of [left - 4, right + 4]) this.world.addSegmentWall(edge, top, edge, floor, 8, 1, 0);
      for (const edge of [top - 4, floor + 4]) this.world.addSegmentWall(left, edge, right, edge, 8, 1, 0);
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const x = left + (col + 0.5) * cellW;
          const y = floor - (rows - row - 0.5) * cellH;
          const collider = this.world.world.createCollider(this.world.rapier.ColliderDesc
            .cuboid(cellW / 200, cellH / 200).setTranslation(x / 100, y / 100)
            .setFriction(0).setRestitution(1));
          this.bricks.set(collider.handle, { x, y, row, side });
        }
      }
    }
    this.launchRound(1);
  }

  private launchRound(round: number) {
    for (const ball of this.balls) this.world.removeBall(ball);
    this.balls = [];
    this.round = round;
    const count = [2 ** round, this.p.rival];
    // A matched sequence of launch angles and positions for both boards.
    for (let i = 0; i < Math.max(...count); i++) {
      const offset = this.ctx.rng.range(-boardW * 0.45, boardW * 0.45);
      const angle = this.ctx.rng.range(-0.77, 0.77);
      const y = top + this.ctx.rng.range(16, 55);
      for (const [side, cx] of boardCenters.entries()) {
        if (i >= count[side]) continue;
        const ball = this.world.addBall({ x: cx + offset, y, vx: this.p.ballSpeed * Math.sin(angle),
          vy: this.p.ballSpeed * Math.cos(angle), radius: 4.1, friction: 0, restitution: 1,
          linearDamping: 0, userData: side });
        // Pass through other balls, collide with all fixed geometry.
        ball.collider.setCollisionGroups((2 << 16) | 1);
        this.balls.push(ball);
      }
    }
  }

  step(dt: number, time: number) {
    this.flashes = this.flashes.filter(f => time - f.time < 0.24);
    if (this.complete) return;
    const next = 1 + Math.floor(time / this.p.roundSec);
    if (next > this.p.rounds) { this.complete = true; return; }
    if (next !== this.round) this.launchRound(next);
    for (const pair of this.world.step(dt)) {
      if (!pair.started) continue;
      const handle = this.bricks.has(pair.handleA) ? pair.handleA : pair.handleB;
      const hit = this.bricks.get(handle);
      if (!hit) continue;
      this.world.world.removeCollider(this.world.world.getCollider(handle), true);
      this.bricks.delete(handle);
      this.remaining[hit.side]--;
      this.flashes.push({ ...hit, time });
      if (time - this.lastTone > 0.12) {
        this.ctx.emitAudio({ kind: "melody", midiNote: [60, 64, 67, 69, 72][hit.row % 5],
          timeSec: time, velocity: 0.45, pan: hit.side ? 0.4 : -0.4 });
        this.lastTone = time;
      }
    }
    if (Math.min(...this.remaining) === 0) {
      this.complete = true;
      this.ctx.emitAudio({ kind: "climax", kit: "chime-complete", velocity: 0.8, pan: 0, timeSec: time });
    }
  }

  draw(gfx: Canvas2DLike, time: number) {
    gfx.clear(theme.bg);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight);
    const c = gfx.raw;
    const colors = [theme.coral, theme.cyan];
    c.textAlign = "center";
    for (const [side, x] of boardCenters.entries()) {
      c.fillStyle = colors[side];
      c.font = '700 34px "Outfit", sans-serif';
      c.fillText(side ? `${this.p.rival} BALLS` : `${2 ** this.round} BALLS`, x, top - 23);
      c.font = '700 19px "JetBrains Mono", monospace';
      c.fillText(side ? "CONSTANT" : "DOUBLING", x, top - 64);
      c.fillStyle = "#111E2D";
      c.fillRect(x - boardW / 2, top, boardW, floor - top);
      c.lineWidth = 2;
      c.strokeStyle = colors[side];
      c.strokeRect(x - boardW / 2, top, boardW, floor - top);
      c.fillStyle = theme.ink;
      c.font = '700 31px "JetBrains Mono", monospace';
      c.fillText(`${this.remaining[side]} LEFT`, x, floor + 48);
    }
    for (const b of this.bricks.values()) {
      c.fillStyle = colors[b.side];
      c.globalAlpha = 0.36 + (1 - b.row / rows) * 0.50;
      c.fillRect(b.x - cellW / 2 + 1, b.y - cellH / 2 + 1, cellW - 2, cellH - 2);
    }
    c.globalAlpha = 1;
    for (const hit of this.flashes) {
      const age = (time - hit.time) / 0.24;
      c.strokeStyle = colors[hit.side];
      c.globalAlpha = 1 - age;
      c.lineWidth = 2;
      c.beginPath(); c.arc(hit.x, hit.y, 5 + age * 13, 0, 2 * Math.PI); c.stroke();
    }
    c.globalAlpha = 1;
    for (const b of this.balls) {
      const p = this.world.getBallPos(b);
      c.fillStyle = colors[Number(b.userData)];
      c.beginPath(); c.arc(p.x, p.y, b.radius, 0, Math.PI * 2); c.fill();
    }
  }

  getSnapshot(): SceneSnapshot {
    const [a, b] = this.remaining;
    const winner = a === b ? "Tie game" : a < b ? "Doubling wins" : `${this.rivalName} wins`;
    return { fillRatio: 1 - Math.min(a, b) / (rows * cols), count: this.balls.length,
      metricLabel: this.complete ? winner : `Round ${this.round}  /  Blocks left below`,
      isComplete: this.complete, climaxReached: this.complete };
  }

  dispose() { this.world.free(); }
}
