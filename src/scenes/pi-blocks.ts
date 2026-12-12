import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import {
  darken,
  drawStudioBackdrop,
  hexToRgb,
  lighten,
  rgba,
} from "../render/shaders-2d.js";

/**
 * Galperin Pi Blocks (Exact Event-Driven 1D Elastic Solver):
 * Two sliding blocks of mass 1 kg and 100^k kg bounce elastically between a wall and
 * each other — counting 31, 314, and 3,141 collisions that spell out the digits of Pi.
 */
export class PiBlocksScene implements MotionScene {
  readonly id = "pi-blocks";
  readonly title = "Two Blocks Compute Pi";
  readonly defaultHook = "Why do two colliding blocks count **PI**?";
  readonly accentColor = "#FACC15";
  readonly defaultAudio = {
    mode: "midi-note" as const,
    midiTrack: "moonlight-sonata",
    instrument: "felt-piano" as const,
    foleyKit: "wood-knock" as const,
  };

  private ctx!: SceneContext;
  private rounds = [1, 2, 3];
  private wallX = -320;
  private floorY = 180;
  private roundIdx = 0;
  private m1 = 1;
  private m2 = 100;
  private w1 = 80;
  private w2 = 132;
  private x1 = -170;
  private x2 = 90;
  private v1 = 0;
  private v2 = -175;
  private collisions = 0;
  private flashWall = 0;
  private flashHit = 0;
  private soundCd = 0;
  private roundDone = false;
  private roundPause = 0;
  private complete = false;

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    this.wallX = Number(ctx.config.sceneParams.wallX ?? -320);
    this.floorY = Number(ctx.config.sceneParams.floorY ?? 180);
    this.startRound(0, 0);
  }

  private startRound(idx: number, simTime: number): void {
    this.roundIdx = idx;
    const k = this.rounds[idx]!;
    this.m1 = 1;
    this.m2 = 100 ** k;
    this.w1 = 80;
    this.w2 = 132 + idx * 24;
    this.x1 = this.wallX + 150;
    this.x2 = this.wallX + 410;
    this.v1 = 0;
    this.v2 = -180;
    this.collisions = 0;
    this.roundDone = false;
    this.roundPause = 0;
    if (idx > 0) {
      this.ctx.emitAudio({ timeSec: simTime, kind: "melody", velocity: 0.78, pan: 0 });
    }
  }

  private emitClack(simTime: number, xPos: number): void {
    if (this.soundCd > 0) return;
    this.soundCd = 0.045;
    const pan = Math.max(-0.8, Math.min(0.8, xPos / 400));
    this.ctx.emitAudio({
      timeSec: simTime,
      kind: "foley",
      kit: "wood-knock",
      velocity: 0.64,
      pan,
    });
    this.ctx.emitAudio({
      timeSec: simTime,
      kind: "melody",
      velocity: 0.56,
      pan,
    });
  }

  step(dt: number, simTime: number): void {
    if (this.complete) return;
    this.flashWall = Math.max(0, this.flashWall - dt * 5.0);
    this.flashHit = Math.max(0, this.flashHit - dt * 6.0);
    this.soundCd = Math.max(0, this.soundCd - dt);

    if (this.roundDone) {
      this.roundPause -= dt;
      if (this.roundPause <= 0) {
        if (this.roundIdx + 1 < this.rounds.length) {
          this.startRound(this.roundIdx + 1, simTime);
        } else {
          this.complete = true;
          this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.92, pan: 0 });
        }
      }
      return;
    }

    let rem = dt;
    let guard = 0;
    while (rem > 1e-11 && guard < 4000) {
      guard += 1;
      let tWall = Infinity;
      if (this.v1 < -1e-12) {
        tWall = Math.max(0, (this.x1 - this.wallX) / -this.v1);
      }
      let tPair = Infinity;
      const relV = this.v1 - this.v2;
      if (relV > 1e-12) {
        tPair = Math.max(0, (this.x2 - (this.x1 + this.w1)) / relV);
      }
      const tNext = Math.min(tWall, tPair);
      if (tNext > rem) {
        this.x1 += this.v1 * rem;
        this.x2 += this.v2 * rem;
        break;
      }

      this.x1 += this.v1 * tNext;
      this.x2 += this.v2 * tNext;
      rem -= tNext;

      if (tWall <= tPair) {
        this.x1 = this.wallX;
        this.v1 = -this.v1;
        this.collisions += 1;
        this.flashWall = 1.0;
        this.emitClack(simTime, this.wallX);
      } else {
        this.x2 = this.x1 + this.w1;
        const u1 = this.v1;
        const u2 = this.v2;
        this.v1 = ((this.m1 - this.m2) * u1 + 2 * this.m2 * u2) / (this.m1 + this.m2);
        this.v2 = ((this.m2 - this.m1) * u2 + 2 * this.m1 * u1) / (this.m1 + this.m2);
        this.collisions += 1;
        this.flashHit = 1.0;
        this.emitClack(simTime, this.x2);
      }
    }

    if (this.v1 >= 0 && this.v2 >= this.v1 && this.x1 > this.wallX + 120) {
      this.roundDone = true;
      this.roundPause = this.roundIdx + 1 < this.rounds.length ? 1.25 : 0.2;
      this.ctx.emitAudio({ timeSec: simTime, kind: "melody", velocity: 0.9, pan: 0 });
    }
  }

  private drawBeveledBlock(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    hex: string,
    label: string,
    flash: number
  ): void {
    const rgb = hexToRgb(hex);
    ctx.save();
    ctx.shadowColor = hex;
    ctx.shadowBlur = 18 + flash * 16;

    const grad = ctx.createLinearGradient(x, y, x + w, y + h);
    grad.addColorStop(0, rgba(lighten(rgb, 0.45 + flash * 0.3), 1));
    grad.addColorStop(0.5, rgba(rgb, 1));
    grad.addColorStop(1, rgba(darken(rgb, 0.45), 1));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 10);
    ctx.fill();

    ctx.shadowBlur = 0;
    ctx.strokeStyle = rgba(lighten(rgb, 0.72), 0.85);
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = "#FFFFFF";
    ctx.font = '700 24px "Outfit", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x + w * 0.5, y + h * 0.5);
    ctx.restore();
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    drawStudioBackdrop(gfx, this.accentColor, this.flashHit * 0.35);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;
    const wx = this.wallX;
    const fy = this.floorY;

    // Illuminated wall + track
    ctx.save();
    ctx.lineCap = "round";
    ctx.shadowColor = this.flashWall > 0.2 ? "#FFFFFF" : "#38BDF8";
    ctx.shadowBlur = 22;
    ctx.strokeStyle = this.flashWall > 0.2 ? "#FFFFFF" : "#67E8F9";
    ctx.lineWidth = 6.5;
    ctx.beginPath();
    ctx.moveTo(wx, fy - 330);
    ctx.lineTo(wx, fy);
    ctx.lineTo(420, fy);
    ctx.stroke();
    ctx.restore();

    const dx1 = Math.min(this.x1, 290);
    const dx2 = Math.max(dx1 + this.w1 + 4, Math.min(this.x2, 390));

    this.drawBeveledBlock(ctx, dx1, fy - this.w1, this.w1, this.w1, "#06B6D4", "1 kg", this.flashHit);
    const k = this.rounds[this.roundIdx]!;
    this.drawBeveledBlock(
      ctx,
      dx2,
      fy - this.w2,
      this.w2,
      this.w2,
      "#EAB308",
      `${(100 ** k).toLocaleString()} kg`,
      this.flashHit
    );

    // Crisp floating-point collision digit counter
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = this.roundDone ? "#FACC15" : "#F8FAFC";
    ctx.font = '800 54px "Outfit", sans-serif';
    ctx.fillText(`COLLISIONS: ${this.collisions.toLocaleString()}`, 20, fy - 405);
    if (this.roundDone) {
      ctx.fillStyle = "#67E8F9";
      ctx.font = '700 34px "Outfit", sans-serif';
      ctx.fillText("π = 3.14159...", 20, fy - 340);
    }
    ctx.restore();
  }

  getSnapshot(): SceneSnapshot {
    const k = this.rounds[this.roundIdx]!;
    const target = Math.floor(Math.PI * 10 ** k);
    const roundProg = Math.min(1, this.collisions / Math.max(1, target));
    const overall = this.complete ? 1.0 : (this.roundIdx + roundProg) / this.rounds.length;
    return {
      fillRatio: overall,
      count: this.collisions,
      metricLabel: `HITS: ${this.collisions.toLocaleString()} (π)`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
