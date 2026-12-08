/**
 * Unified Canvas2D interface shared identically between headless `skia-canvas`
 * and live interactive browser HTML5 `<canvas>` in Vite preview.
 */
export interface Canvas2DLike {
  readonly width: number;
  readonly height: number;
  readonly raw: CanvasRenderingContext2D;

  save(): void;
  restore(): void;
  clear(color?: string): void;
  setWorldTransform(viewWidth: number, viewHeight: number, zoom?: number): void;
}

export class UnifiedCanvasContext implements Canvas2DLike {
  readonly width: number;
  readonly height: number;
  readonly raw: CanvasRenderingContext2D;

  constructor(width: number, height: number, raw: CanvasRenderingContext2D) {
    this.width = width;
    this.height = height;
    this.raw = raw;
    this.raw.imageSmoothingEnabled = true;
    this.raw.imageSmoothingQuality = "high";
  }

  save(): void {
    this.raw.save();
  }

  restore(): void {
    this.raw.restore();
  }

  clear(color = "#060811"): void {
    this.raw.save();
    this.raw.setTransform(1, 0, 0, 1, 0, 0);
    this.raw.fillStyle = color;
    this.raw.fillRect(0, 0, this.width, this.height);
    this.raw.restore();
  }

  /**
   * Maps logical center-origin world coordinates (e.g. 1080x1920 or 1920x1080)
   * cleanly onto the target canvas pixels with floating-point subpixel precision.
   */
  setWorldTransform(viewWidth: number, viewHeight: number, zoom = 1.0): void {
    const scale = Math.min(this.width / viewWidth, this.height / viewHeight) * zoom;
    this.raw.setTransform(scale, 0, 0, scale, this.width * 0.5, this.height * 0.5);
  }
}
