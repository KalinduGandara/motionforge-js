/**
 * Deterministic fixed-timestep integer tick clock (default 240 Hz)
 * with exact integer-ratio frame scheduling (default 60 FPS).
 */
export class FixedClock {
  readonly tickRate: number;
  readonly fps: number;
  readonly dt: number;
  readonly ticksPerFrame: number;

  private _tick = 0;
  private _frame = 0;

  constructor(tickRate = 240, fps = 60) {
    if (tickRate <= 0 || fps <= 0) {
      throw new Error(`Invalid clock parameters: tickRate=${tickRate}, fps=${fps}`);
    }
    this.tickRate = Math.round(tickRate);
    this.fps = Math.round(fps);
    this.dt = 1 / this.tickRate;
    this.ticksPerFrame = this.tickRate / this.fps;
  }

  get tick(): number {
    return this._tick;
  }

  get frame(): number {
    return this._frame;
  }

  get time(): number {
    return this._tick / this.tickRate;
  }

  advanceTick(): number {
    this._tick += 1;
    return this._tick;
  }

  isFrameDue(): boolean {
    // Exact rational comparison without floating-point accumulation drift:
    // frame * tickRate <= tick * fps
    return this._frame * this.tickRate <= this._tick * this.fps;
  }

  consumeFrame(): { frameIndex: number; simTime: number } {
    const idx = this._frame;
    this._frame += 1;
    return { frameIndex: idx, simTime: idx / this.fps };
  }

  reset(): void {
    this._tick = 0;
    this._frame = 0;
  }
}
