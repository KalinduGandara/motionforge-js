import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import {
  drawGlossySphere,
  drawStudioBackdrop,
  hexToRgb,
  lighten,
  rgba,
  type RgbColor,
} from "../render/shaders-2d.js";

interface SwarmBall {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
}

interface FloorBarrier {
  y: number;
  maxHp: number;
  hp: number;
  broken: boolean;
  flash: number;
}

interface Shard {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: RgbColor;
}

interface TowerState {
  name: string;
  xCenter: number;
  width: number;
  accentHex: string;
  color: RgbColor;
  multiplier: number;
  totalCount: number;
  floorIndex: number; // 0..floors.length
  finished: boolean;
  finishTime: number;
  balls: SwarmBall[];
  floors: FloorBarrier[];
}

function fmtCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  return Math.round(n).toLocaleString("en-US");
}

/**
 * 1 Orb (×10) vs. 1,000 Orbs (×2) — Twin-Reactor Descent (Luminous Kinetic Atelier):
 * Two side-by-side luminous glass towers with 7 escalating energy barriers.
 * Left starts with 1,000 orbs (×2 per floor); Right starts with 1 orb (×10 per floor).
 * Watch the ×10 underdog catch up from Floor 1 to overtake 32,000+ orbs in a dramatic comeback!
 */
export class SwarmRaceScene implements MotionScene {
  readonly id = "swarm-race";
  readonly title = "1 Orb (×10) vs. 1,000 Orbs (×2)";
  readonly defaultHook = "**1 Orb (×10)** vs **1,000 Orbs (×2)** — pick a side";
  readonly accentColor = "#22D3EE";
  readonly defaultAudio = {
    mode: "stem-slice" as const,
    midiTrack: "ode-to-joy",
    instrument: "kalimba" as const,
    foleyKit: "wood-knock" as const,
  };

  private ctx!: SceneContext;
  // Calibrated so BOTH towers use identical 1.0 HP/bounce per orb:
  // Left (1,000 ×2 -> 64k) rockets to Floor 7 early, while Right (1 ×10 -> 1M) starts slow
  // and explodes past Left on Floor 7 for a dramatic last-moment underdog comeback!
  private readonly floorHps = [16, 125, 1_000, 8_000, 64_000, 500_000, 3_300_000];
  private readonly maxVisualBalls = 280;

  private towerTop = -410;
  private towerBottom = 340;
  private towerWidth = 370;

  private left!: TowerState;
  private right!: TowerState;
  private shards: Shard[] = [];
  private winner: "left" | "right" | null = null;
  private flash = 0;
  private complete = false;
  private lastMelody = -1;
  private lastFoley = -1;

  setup(ctx: SceneContext): void {
    this.ctx = ctx;
    this.shards = [];
    this.winner = null;
    this.flash = 0;
    this.complete = false;
    this.lastMelody = -1;
    this.lastFoley = -1;

    const isPortrait = ctx.viewHeight > ctx.viewWidth;
    this.towerTop = isPortrait ? -405 : -340;
    this.towerBottom = isPortrait ? 335 : 340;
    this.towerWidth = isPortrait ? 375 : 430;
    const gap = isPortrait ? 64 : 110;
    const halfSpan = this.towerWidth * 0.5 + gap * 0.5;

    this.left = this.createTower("1,000 ORBS", -halfSpan, "#22D3EE", 2, 1000);
    this.right = this.createTower("1 ORB", halfSpan, "#FB7185", 10, 1);
  }

  private createTower(
    name: string,
    xCenter: number,
    accentHex: string,
    multiplier: number,
    initialCount: number
  ): TowerState {
    const h = this.towerBottom - this.towerTop;
    const floors: FloorBarrier[] = this.floorHps.map((hp, idx) => ({
      y: this.towerTop + ((idx + 1) / this.floorHps.length) * h,
      maxHp: hp,
      hp,
      broken: false,
      flash: 0,
    }));

    const tower: TowerState = {
      name,
      xCenter,
      width: this.towerWidth,
      accentHex,
      color: hexToRgb(accentHex),
      multiplier,
      totalCount: initialCount,
      floorIndex: 0,
      finished: false,
      finishTime: 0,
      balls: [],
      floors,
    };

    this.syncVisualBalls(tower, this.towerTop + 42);
    return tower;
  }

  private syncVisualBalls(tower: TowerState, spawnY: number): void {
    const target = Math.min(this.maxVisualBalls, tower.totalCount);
    const halfW = tower.width * 0.5 - 12;
    const ballR = tower.totalCount === 1 ? 11 : tower.totalCount <= 10 ? 8.5 : tower.totalCount <= 100 ? 6 : 4.2;

    for (const b of tower.balls) b.r = ballR;

    while (tower.balls.length < target) {
      tower.balls.push({
        x: tower.xCenter + this.ctx.rng.range(-halfW, halfW),
        y: spawnY + this.ctx.rng.range(-28, 12),
        vx: this.ctx.rng.range(-240, 240),
        vy: this.ctx.rng.range(-260, 80),
        r: ballR,
      });
    }
  }

  private stepTower(tower: TowerState, dt: number, simTime: number, sidePan: number): void {
    const halfW = tower.width * 0.5 - 4;
    const leftWall = tower.xCenter - halfW;
    const rightWall = tower.xCenter + halfW;
    const activeFloor = tower.floorIndex < tower.floors.length ? tower.floors[tower.floorIndex]! : null;
    const floorY = activeFloor ? activeFloor.y : this.towerBottom;

    for (const f of tower.floors) {
      f.flash = Math.max(0, f.flash - dt * 4.5);
    }

    // Pure, identical per-orb attack (1.0 HP per orb bounce on BOTH sides):
    // Bounce rate ~3.2/sec -> Left reaches Floor 7 at ~7s and takes ~16s on Floor 7 (~23s total);
    // Right starts slow on Floor 1 (~5s), then ×10 explodes to 1,000,000 orbs and wins right at ~21s!
    const gravity = 2800;
    const bounceVel = 435;
    const swarmScale = tower.totalCount / Math.max(1, tower.balls.length);
    const damagePerImpact = swarmScale * 1.0;

    let floorBrokenNow = false;

    for (const b of tower.balls) {
      b.vy += gravity * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;

      if (b.x - b.r < leftWall) {
        b.x = leftWall + b.r;
        b.vx = Math.abs(b.vx);
      } else if (b.x + b.r > rightWall) {
        b.x = rightWall - b.r;
        b.vx = -Math.abs(b.vx);
      }

      if (b.y - b.r < this.towerTop + 4) {
        b.y = this.towerTop + 4 + b.r;
        b.vy = Math.abs(b.vy) * 0.85;
      }

      if (b.y + b.r >= floorY) {
        b.y = floorY - b.r;
        b.vy = -(bounceVel + this.ctx.rng.range(-45, 55));
        b.vx += this.ctx.rng.range(-45, 45);
        b.vx = Math.max(-320, Math.min(320, b.vx));

        if (activeFloor && !activeFloor.broken && !tower.finished) {
          activeFloor.hp -= damagePerImpact;
          activeFloor.flash = Math.min(1, activeFloor.flash + 0.25);

          if (tower.totalCount <= 10 && simTime - this.lastFoley >= 0.14) {
            this.lastFoley = simTime;
            this.ctx.emitAudio({
              timeSec: simTime,
              kind: "foley",
              kit: "wood-knock",
              velocity: 0.45,
              pan: sidePan,
            });
          }

          if (activeFloor.hp <= 0) {
            activeFloor.hp = 0;
            activeFloor.broken = true;
            floorBrokenNow = true;
          }
        }
      }
    }

    if (floorBrokenNow && activeFloor) {
      // Barrier shatter effect!
      for (let k = 0; k < 22; k++) {
        const px = tower.xCenter + this.ctx.rng.range(-halfW, halfW);
        const life = this.ctx.rng.range(0.32, 0.72);
        this.shards.push({
          x: px,
          y: activeFloor.y,
          vx: this.ctx.rng.range(-180, 180),
          vy: this.ctx.rng.range(-220, 110),
          life,
          maxLife: life,
          color: tower.color,
        });
      }

      tower.floorIndex += 1;
      this.flash = Math.min(1, this.flash + 0.55);

      if (simTime - this.lastMelody >= 0.08) {
        this.lastMelody = simTime;
        this.ctx.emitAudio({
          timeSec: simTime,
          kind: "melody",
          velocity: 0.78 + (tower.floorIndex / tower.floors.length) * 0.2,
          pan: sidePan,
        });
      }

      if (tower.floorIndex >= tower.floors.length) {
        tower.finished = true;
        tower.finishTime = simTime;
        if (!this.winner) {
          this.winner = tower === this.left ? "left" : "right";
          this.complete = true;
          this.flash = 1.0;
          this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.96, pan: sidePan });
        }
      } else {
        // Multiply orbs!
        tower.totalCount *= tower.multiplier;
        this.syncVisualBalls(tower, activeFloor.y - 16);
      }
    }
  }

  step(dt: number, simTime: number): void {
    this.flash = Math.max(0, this.flash - dt * 3.0);

    for (let i = this.shards.length - 1; i >= 0; i--) {
      const s = this.shards[i]!;
      s.life -= dt;
      if (s.life <= 0) {
        this.shards.splice(i, 1);
        continue;
      }
      s.vy += 420 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
    }

    if (this.complete) return;

    this.stepTower(this.left, dt, simTime, -0.55);
    if (!this.complete) {
      this.stepTower(this.right, dt, simTime, 0.55);
    }
  }

  private drawTower(ctx: CanvasRenderingContext2D, tower: TowerState, isLeader: boolean, isWinner: boolean): void {
    const halfW = tower.width * 0.5;
    const x0 = tower.xCenter - halfW;
    const h = this.towerBottom - this.towerTop;

    // 1. Tower Header (above the glass chamber)
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    if (isWinner) {
      ctx.font = '800 22px "JetBrains Mono", monospace';
      ctx.fillStyle = "#FEF08A";
      ctx.fillText("★ WINNER ★", tower.xCenter, this.towerTop - 108);
    } else if (isLeader) {
      ctx.font = '700 18px "JetBrains Mono", monospace';
      ctx.fillStyle = "#E2E8F0";
      ctx.fillText("LEADER", tower.xCenter, this.towerTop - 108);
    }

    ctx.font = '800 44px "Outfit", sans-serif';
    ctx.fillStyle = "#FFFFFF";
    ctx.fillText(fmtCount(tower.totalCount), tower.xCenter, this.towerTop - 70);

    ctx.font = '700 20px "JetBrains Mono", monospace';
    ctx.fillStyle = "rgba(203, 213, 225, 0.85)";
    const fl = Math.min(tower.floors.length, tower.floorIndex + 1);
    ctx.fillText(
      tower.finished ? "CLEARED 7/7" : `FLOOR ${fl}/${tower.floors.length}`,
      tower.xCenter,
      this.towerTop - 38
    );

    ctx.font = '800 20px "JetBrains Mono", monospace';
    ctx.fillStyle = tower.accentHex;
    ctx.fillText(`×${tower.multiplier} PER FLOOR`, tower.xCenter, this.towerTop - 14);
    ctx.restore();

    // 2. Chamber Glass Backdrop
    ctx.save();
    ctx.fillStyle = "rgba(9, 13, 25, 0.85)";
    ctx.beginPath();
    ctx.roundRect(x0, this.towerTop, tower.width, h, 14);
    ctx.fill();

    // Subtle swarm energy fill inside active zone when count >= 1,000
    if (tower.totalCount >= 1000) {
      const activeY =
        tower.floorIndex < tower.floors.length ? tower.floors[tower.floorIndex]!.y : this.towerBottom;
      const density = Math.min(0.28, 0.06 + Math.log10(tower.totalCount / 100) * 0.065);
      const grad = ctx.createLinearGradient(0, this.towerTop, 0, activeY);
      grad.addColorStop(0, rgba(tower.color, density * 0.4));
      grad.addColorStop(1, rgba(tower.color, density));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(x0 + 2, this.towerTop + 2, tower.width - 4, Math.max(0, activeY - this.towerTop - 2), 12);
      ctx.fill();
    }

    // 3. Draw bouncing orbs
    if (tower.balls.length <= 20) {
      for (const b of tower.balls) {
        drawGlossySphere(ctx, b.x, b.y, b.r, tower.color, { glow: true, glowAlpha: 0.75 });
      }
    } else {
      // Crisp high-density luminous swarm particles
      ctx.fillStyle = rgba(lighten(tower.color, 0.25), 0.92);
      ctx.beginPath();
      for (const b of tower.balls) {
        ctx.moveTo(b.x + b.r, b.y);
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      }
      ctx.fill();
    }

    // 4. Unbroken energy-barrier floors + centered HP labels
    for (let i = tower.floorIndex; i < tower.floors.length; i++) {
      const f = tower.floors[i]!;
      if (f.broken) continue;
      const isCurrent = i === tower.floorIndex;
      const hpText = Math.ceil(f.hp).toLocaleString("en-US");

      ctx.save();
      ctx.strokeStyle = isCurrent
        ? rgba(lighten(tower.color, 0.65), 0.95)
        : rgba(tower.color, 0.45);
      ctx.lineWidth = isCurrent ? 4.5 + f.flash * 2 : 2;
      if (isCurrent) {
        ctx.shadowColor = tower.accentHex;
        ctx.shadowBlur = 12 + f.flash * 10;
      }
      ctx.beginPath();
      ctx.moveTo(x0 + 4, f.y);
      ctx.lineTo(x0 + tower.width - 4, f.y);
      ctx.stroke();

      // Pill behind HP text for crisp legibility over dense swarms
      ctx.shadowBlur = 0;
      ctx.font = `800 ${isCurrent ? 28 : 21}px "JetBrains Mono", monospace`;
      const tw = ctx.measureText(hpText).width;
      ctx.fillStyle = "rgba(5, 7, 14, 0.88)";
      ctx.beginPath();
      ctx.roundRect(tower.xCenter - tw * 0.5 - 12, f.y - 16, tw + 24, 32, 8);
      ctx.fill();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = isCurrent ? "#FFFFFF" : rgba(lighten(tower.color, 0.45), 0.9);
      ctx.fillText(hpText, tower.xCenter, f.y + 1);
      ctx.restore();
    }

    // 5. Outer luminous tower frame
    ctx.shadowColor = isWinner ? "#FEF08A" : tower.accentHex;
    ctx.shadowBlur = isWinner ? 24 : 14;
    ctx.strokeStyle = isWinner ? "#FEF08A" : rgba(lighten(tower.color, 0.35), 0.9);
    ctx.lineWidth = isWinner ? 5 : 3.5;
    ctx.beginPath();
    ctx.roundRect(x0, this.towerTop, tower.width, h, 14);
    ctx.stroke();
    ctx.restore();
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    drawStudioBackdrop(gfx, this.accentColor, this.complete ? 1 : this.flash * 0.38);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;

    const leftProg =
      this.left.floorIndex +
      (this.left.floorIndex < this.left.floors.length
        ? 1 - this.left.floors[this.left.floorIndex]!.hp / this.left.floors[this.left.floorIndex]!.maxHp
        : 0);
    const rightProg =
      this.right.floorIndex +
      (this.right.floorIndex < this.right.floors.length
        ? 1 - this.right.floors[this.right.floorIndex]!.hp / this.right.floors[this.right.floorIndex]!.maxHp
        : 0);

    this.drawTower(ctx, this.left, leftProg >= rightProg, this.winner === "left");
    this.drawTower(ctx, this.right, rightProg > leftProg, this.winner === "right");

    // Center VS badge
    ctx.save();
    ctx.fillStyle = "rgba(10, 14, 26, 0.92)";
    ctx.strokeStyle = "rgba(148, 163, 184, 0.4)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, (this.towerTop + this.towerBottom) * 0.5, 28, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.font = '800 22px "Outfit", sans-serif';
    ctx.fillStyle = "#F8FAFC";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("VS", 0, (this.towerTop + this.towerBottom) * 0.5 + 1);
    ctx.restore();

    // Shattered barrier shards
    for (const s of this.shards) {
      const a = Math.max(0, s.life / s.maxLife);
      ctx.save();
      ctx.fillStyle = rgba(lighten(s.color, 0.35), a);
      ctx.fillRect(s.x - 3, s.y - 3, 6, 6);
      ctx.restore();
    }
  }

  getSnapshot(): SceneSnapshot {
    const bestFloor = Math.max(this.left.floorIndex, this.right.floorIndex);
    const leftProg =
      this.left.floorIndex +
      (this.left.floorIndex < this.left.floors.length
        ? 1 - this.left.floors[this.left.floorIndex]!.hp / this.left.floors[this.left.floorIndex]!.maxHp
        : 0);
    const rightProg =
      this.right.floorIndex +
      (this.right.floorIndex < this.right.floors.length
        ? 1 - this.right.floors[this.right.floorIndex]!.hp / this.right.floors[this.right.floorIndex]!.maxHp
        : 0);
    const maxProg = Math.max(leftProg, rightProg) / this.floorHps.length;
    const fill = this.complete ? 1 : Math.min(0.99, maxProg);

    return {
      fillRatio: fill,
      count: bestFloor,
      metricLabel: this.complete
        ? this.winner === "right"
          ? `1 ORB (×10) WINS · ${fmtCount(this.right.totalCount)}`
          : `1,000 ORBS (×2) WINS · ${fmtCount(this.left.totalCount)}`
        : `${fmtCount(this.left.totalCount)} VS ${fmtCount(this.right.totalCount)}`,
      isComplete: this.complete,
      climaxReached: this.complete,
    };
  }
}
