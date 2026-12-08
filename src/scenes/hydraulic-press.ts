import type { MotionScene, SceneContext, SceneSnapshot } from "./types.js";
import { evaluateContainerFill } from "../physics/packing.js";
import { RapierWorld, type BallBody } from "../physics/rapier-world.js";
import {
  drawGlossySphere,
  drawStudioBackdrop,
  hslToRgb,
  rgba,
} from "../render/shaders-2d.js";

interface CrushBallMeta {
  hue: number;
}

const DOUBLING_COUNTS = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512] as const;
const DOUBLING_RADII = [76, 62, 51, 42, 35, 29, 24, 19.5, 16, 13.5] as const;

/**
 * Hydraulic Press Doubles Every Ball (Full-Bottom Squish State Machine):
 * On every stroke the piston drives flush to the hopper floor (`pistonBottom === floorInnerY`),
 * squashing all spheres until zero remain visible. As the piston rises, exact 2x smaller
 * glossy spheres spring upward from beneath it until 512 pack the U-hopper completely full.
 */
export class HydraulicPressScene implements MotionScene {
  readonly id = "hydraulic-press";
  readonly title = "Hydraulic Press Doubles Every Ball";
  readonly defaultHook = "Every crush **DOUBLES** all balls until full";
  readonly accentColor = "#00E5FF";
  readonly defaultAudio = {
    mode: "stem-slice" as const,
    midiTrack: "ode-to-joy",
    instrument: "felt-piano" as const,
    foleyKit: "soft-thud" as const,
  };

  private ctx!: SceneContext;
  private world!: RapierWorld;
  private hopperW = 600;
  private hopperH = 680;
  private floorY = 340;
  private floorInnerY = 333;
  private topY = -320;
  private pistonTopY = -278;
  private pistonBottomY = 309;
  private pistonY = -278;
  private pistonState: "descend" | "bottom_hold" | "ascend" | "settle" = "descend";
  private stateTimer = 0;
  private stageIdx = 0;
  private squishedInvisible = false;
  private crushFlash = 0;
  private fillStats = { areaDensity: 0, fillRatio: 0, heightRatio: 0, isTrulyFull: false };
  private climaxReached = false;
  private lastImpactAudio = -1;
  private tickCounter = 0;
  private ballLookup = new Map<number, BallBody>();

  async setup(ctx: SceneContext): Promise<void> {
    this.ctx = ctx;
    this.hopperW = Number(ctx.config.sceneParams.hopperW ?? 600);
    this.hopperH = Number(ctx.config.sceneParams.hopperH ?? 680);
    this.floorY = this.hopperH * 0.5;
    this.floorInnerY = this.floorY - 7;
    this.topY = -this.hopperH * 0.46;
    this.pistonTopY = this.topY + 42;
    this.pistonBottomY = this.floorInnerY - 24; // pistonBottom (pistonY + 24) seals flush on floorInnerY
    this.pistonY = this.pistonTopY;

    this.world = await RapierWorld.create(0, 1180);
    const hw = this.hopperW * 0.5;
    this.world.addSegmentWall(-hw, this.topY - 40, -hw, this.floorY, 14, 0.72, 0.08);
    this.world.addSegmentWall(-hw, this.floorY, hw, this.floorY, 14, 0.65, 0.1);
    this.world.addSegmentWall(hw, this.topY - 40, hw, this.floorY, 14, 0.72, 0.08);

    this.spawnStageBalls(DOUBLING_COUNTS[0], DOUBLING_RADII[0], false);
    this.updateFillStats();
  }

  private clearAllBalls(): void {
    for (const b of this.world.allBalls()) {
      this.world.removeBall(b);
    }
    this.ballLookup.clear();
  }

  private spawnStageBalls(count: number, radius: number, popUp: boolean): void {
    this.clearAllBalls();
    const innerHalfW = this.hopperW * 0.5 - radius - 10;
    const usableSpanW = Math.max(radius * 2, innerHalfW * 2);
    const cols = Math.max(1, Math.floor(usableSpanW / (radius * 2.06)));
    const stepX = cols > 1 ? usableSpanW / (cols - 1) : 0;

    for (let i = 0; i < count; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const jitterX = count === 1 ? 0 : this.ctx.rng.range(-radius * 0.16, radius * 0.16);
      const x =
        cols === 1
          ? jitterX
          : Math.max(-innerHalfW, Math.min(innerHalfW, -innerHalfW + col * stepX + jitterX));
      const y = this.floorInnerY - radius - 2 - row * (radius * 1.92);
      const vy = popUp ? this.ctx.rng.range(-260, -110) : -80;
      const vx = count === 1 ? this.ctx.rng.range(-90, 90) : this.ctx.rng.range(-120, 120);
      const hue = ((i * 0.6180339887) + this.stageIdx * 0.11) % 1;

      const body = this.world.addBall({
        x,
        y,
        vx,
        vy,
        radius,
        restitution: 0.58,
        friction: 0.09,
        userData: { hue } satisfies CrushBallMeta,
      });
      this.ballLookup.set(body.collider.handle, body);
    }
  }

  private enforcePistonCeiling(): void {
    const pistonBottom = this.pistonY + 24;
    for (const b of this.world.allBalls()) {
      const pos = this.world.getBallPos(b);
      const vel = this.world.getBallVel(b);
      const r = b.radius;
      const maxHalfW = this.hopperW * 0.5 - r - 8;
      const clampedX = Math.max(-maxHalfW, Math.min(maxHalfW, pos.x));
      let nextY = pos.y;
      let nextVy = vel.vy;

      // Ensure no ball ever leaks above or gets left out past the piston head
      if (nextY - r < pistonBottom) {
        nextY = Math.min(this.floorInnerY - r * 0.25, pistonBottom + r);
        if (nextVy < 0) nextVy = Math.abs(nextVy) * 0.25 + 60;
      }
      if (nextY + r > this.floorInnerY) {
        nextY = Math.max(pistonBottom + r * 0.2, this.floorInnerY - r);
      }

      if (clampedX !== pos.x || nextY !== pos.y) {
        this.world.setBallPos(b, clampedX, nextY);
      }
      if (nextVy !== vel.vy) {
        this.world.setBallVel(b, vel.vx, nextVy);
      }
    }
  }

  private updateFillStats(): void {
    const circles = this.world.allBalls().map((b) => {
      const pos = this.world.getBallPos(b);
      return { x: pos.x, y: pos.y, radius: b.radius };
    });
    const usableH = this.floorY - (this.topY + 80);
    const arenaArea = (this.hopperW - 14) * usableH;
    this.fillStats = evaluateContainerFill(circles, {
      arenaAreaPx2: arenaArea,
      bottomY: this.floorY,
      targetTopY: this.topY + 95,
      minAreaDensity: 0.71,
      minHeightRatio: 0.9,
    });
  }

  step(dt: number, simTime: number): void {
    this.crushFlash = Math.max(0, this.crushFlash - dt * 3.5);
    this.tickCounter += 1;

    if (!this.climaxReached) {
      if (this.pistonState === "descend") {
        this.pistonY += 540 * dt;
        if (this.pistonY >= this.pistonBottomY) {
          this.pistonY = this.pistonBottomY;
          this.pistonState = "bottom_hold";
          this.stateTimer = 0.22;
          this.squishedInvisible = true;
          this.crushFlash = 1.0;
          this.clearAllBalls();
          this.ctx.emitAudio({
            timeSec: simTime,
            kind: "foley",
            kit: "soft-thud",
            velocity: 0.92,
            pan: 0,
          });
          this.ctx.emitAudio({
            timeSec: simTime + 0.02,
            kind: "melody",
            velocity: 0.85,
            pan: 0,
          });
        }
      } else if (this.pistonState === "bottom_hold") {
        this.stateTimer -= dt;
        if (this.stateTimer <= 0) {
          this.stageIdx = Math.min(DOUBLING_COUNTS.length - 1, this.stageIdx + 1);
          this.squishedInvisible = false;
          this.spawnStageBalls(
            DOUBLING_COUNTS[this.stageIdx]!,
            DOUBLING_RADII[this.stageIdx]!,
            true
          );
          this.updateFillStats();
          this.pistonState = "ascend";
          this.ctx.emitAudio({
            timeSec: simTime,
            kind: "melody",
            velocity: 0.8,
            pan: 0,
          });
        }
      } else if (this.pistonState === "ascend") {
        this.pistonY -= 540 * dt;
        if (this.pistonY <= this.pistonTopY) {
          this.pistonY = this.pistonTopY;
          this.pistonState = "settle";
          const isFinalStage = this.stageIdx >= DOUBLING_COUNTS.length - 1;
          this.stateTimer = isFinalStage ? 0.72 : 0.38;
        }
      } else {
        this.stateTimer -= dt;
        if (this.stateTimer <= 0) {
          if (this.stageIdx >= DOUBLING_COUNTS.length - 1) {
            this.updateFillStats();
            this.climaxReached = true;
            this.ctx.emitAudio({ timeSec: simTime, kind: "climax", velocity: 0.95, pan: 0 });
          } else {
            this.pistonState = "descend";
          }
        }
      }
    }

    if (!this.squishedInvisible) {
      this.enforcePistonCeiling();
      const pairs = this.world.step(dt);
      this.enforcePistonCeiling();

      if (pairs.length > 0 && simTime - this.lastImpactAudio >= 0.095) {
        for (const p of pairs) {
          if (!p.started) continue;
          if (this.world.isWallHandle(p.handleA) || this.world.isWallHandle(p.handleB)) {
            const ball = this.ballLookup.get(p.handleA) ?? this.ballLookup.get(p.handleB);
            const x = ball ? this.world.getBallPos(ball).x : 0;
            this.lastImpactAudio = simTime;
            this.ctx.emitAudio({
              timeSec: simTime,
              kind: "melody",
              velocity: 0.56,
              pan: Math.max(-0.8, Math.min(0.8, x / (this.hopperW * 0.5))),
            });
            break;
          }
        }
      }

      if (this.tickCounter % 10 === 0) {
        this.updateFillStats();
      }
    }
  }

  draw(gfx: Parameters<MotionScene["draw"]>[0]): void {
    drawStudioBackdrop(gfx, this.accentColor, this.crushFlash * 0.5);
    gfx.setWorldTransform(this.ctx.viewWidth, this.ctx.viewHeight, 1.0);
    const ctx = gfx.raw;
    const hw = this.hopperW * 0.5;
    const pistonBottom = this.pistonY + 24;

    // U-hopper glow wall
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.shadowColor = this.accentColor;
    ctx.shadowBlur = 22;
    ctx.strokeStyle = this.accentColor;
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(-hw, this.topY - 30);
    ctx.lineTo(-hw, this.floorY);
    ctx.lineTo(hw, this.floorY);
    ctx.lineTo(hw, this.topY - 30);
    ctx.stroke();

    ctx.shadowBlur = 6;
    ctx.strokeStyle = "#E6FBFF";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();

    // Glossy 3D spheres clipped strictly beneath pistonBottom (0 balls visible during bottom squish!)
    if (!this.squishedInvisible) {
      const gap = Math.max(0, this.floorInnerY - pistonBottom);
      if (gap > 1.5) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(-hw + 4, pistonBottom, this.hopperW - 8, gap + 12);
        ctx.clip();

        const balls = this.world.allBalls();
        const useGlow = balls.length <= 72;
        for (const b of balls) {
          const pos = this.world.getBallPos(b);
          const meta = b.userData as CrushBallMeta;
          const r = b.radius;
          const clearance = this.floorInnerY - pistonBottom;
          const squishY = clearance < 2 * r ? Math.max(0.04, clearance / (2 * r)) : 1.0;

          if (squishY < 0.99 && pos.y - r <= pistonBottom + 6) {
            const squishX = Math.min(1.65, 1 / Math.sqrt(Math.max(0.14, squishY)));
            const cy = this.floorInnerY - r * squishY;
            ctx.save();
            ctx.translate(pos.x, cy);
            ctx.scale(squishX, squishY);
            drawGlossySphere(ctx, 0, 0, r, hslToRgb(meta.hue, 0.9, 0.56), {
              glow: useGlow,
              glowAlpha: 0.42,
            });
            ctx.restore();
          } else {
            drawGlossySphere(ctx, pos.x, pos.y, r, hslToRgb(meta.hue, 0.9, 0.56), {
              glow: useGlow,
              glowAlpha: 0.42,
            });
          }
        }
        ctx.restore();
      }
    }

    // Custom vector hydraulic press shaft + metallic piston head + pressure gauge drawn on top
    const shaftTop = this.topY - 190;
    const shaftH = Math.max(20, this.pistonY - 24 - shaftTop);
    ctx.save();
    const shaftGrad = ctx.createLinearGradient(-34, 0, 34, 0);
    shaftGrad.addColorStop(0, "#1E2638");
    shaftGrad.addColorStop(0.45, "#51607D");
    shaftGrad.addColorStop(1, "#181E2C");
    ctx.fillStyle = shaftGrad;
    ctx.fillRect(-34, shaftTop, 68, shaftH);

    // Piston body
    const pw = this.hopperW - 18;
    const ph = 48;
    const px = -pw * 0.5;
    const py = this.pistonY - ph * 0.5;
    const headGrad = ctx.createLinearGradient(0, py, 0, py + ph);
    headGrad.addColorStop(0, "#2E384E");
    headGrad.addColorStop(0.5, "#1B2233");
    headGrad.addColorStop(1, "#121722");
    ctx.fillStyle = headGrad;
    ctx.beginPath();
    ctx.roundRect(px, py, pw, ph, 8);
    ctx.fill();

    ctx.fillStyle = this.crushFlash > 0.2 ? "#FF6B6B" : "#FF3B30";
    ctx.fillRect(px + 8, py + ph - 8, pw - 16, 4);

    ctx.strokeStyle = rgba({ r: 0, g: 229, b: 255 }, 0.72);
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(px, py, pw, ph, 8);
    ctx.stroke();

    // Animated circular pressure gauge on shaft
    const gx = 0;
    const gy = shaftTop + 54;
    ctx.beginPath();
    ctx.arc(gx, gy, 24, 0, Math.PI * 2);
    ctx.fillStyle = "#0A0E1A";
    ctx.fill();
    ctx.strokeStyle = "#8BA0C7";
    ctx.lineWidth = 2.5;
    ctx.stroke();

    const needleAng = -Math.PI * 0.78 + this.fillStats.fillRatio * Math.PI * 1.4;
    ctx.beginPath();
    ctx.moveTo(gx, gy);
    ctx.lineTo(gx + Math.cos(needleAng) * 16, gy + Math.sin(needleAng) * 16);
    ctx.strokeStyle = "#FF4D6D";
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.restore();
  }

  getSnapshot(): SceneSnapshot {
    const count = this.squishedInvisible ? 0 : this.world.allBalls().length;
    const stageProgress = this.climaxReached
      ? 1.0
      : Math.max(this.fillStats.fillRatio, this.stageIdx / (DOUBLING_COUNTS.length - 1));
    const pct = this.climaxReached ? 100 : Math.min(99, Math.round(stageProgress * 100));
    const unit = count === 1 ? "BALL" : "BALLS";
    return {
      fillRatio: stageProgress,
      count,
      metricLabel: `${count.toLocaleString()} ${unit} · ${pct}% FULL`,
      isComplete: this.climaxReached,
      climaxReached: this.climaxReached,
    };
  }

  dispose(): void {
    this.world?.free();
  }
}
