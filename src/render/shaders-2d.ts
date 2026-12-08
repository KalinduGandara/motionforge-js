import type { Canvas2DLike } from "./renderer.js";

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export function hslToRgb(h: number, s = 0.88, l = 0.58): RgbColor {
  const hue = ((h % 1) + 1) % 1;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t: number): number => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return {
    r: Math.round(hue2rgb(hue + 1 / 3) * 255),
    g: Math.round(hue2rgb(hue) * 255),
    b: Math.round(hue2rgb(hue - 1 / 3) * 255),
  };
}

export function hexToRgb(hex: string): RgbColor {
  const clean = hex.replace("#", "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  const num = Number.parseInt(full.slice(0, 6), 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

export function rgba(rgb: RgbColor, alpha = 1): string {
  return `rgba(${rgb.r},${rgb.g},${rgb.b},${Math.max(0, Math.min(1, alpha))})`;
}

export function lighten(rgb: RgbColor, amount: number): RgbColor {
  return {
    r: Math.min(255, Math.round(rgb.r + (255 - rgb.r) * amount)),
    g: Math.min(255, Math.round(rgb.g + (255 - rgb.g) * amount)),
    b: Math.min(255, Math.round(rgb.b + (255 - rgb.b) * amount)),
  };
}

export function darken(rgb: RgbColor, amount: number): RgbColor {
  const k = 1 - amount;
  return {
    r: Math.max(0, Math.round(rgb.r * k)),
    g: Math.max(0, Math.round(rgb.g * k)),
    b: Math.max(0, Math.round(rgb.b * k)),
  };
}

/**
 * Draw Kinetic Loops' original Luminous Kinetic Atelier studio backdrop:
 * deep midnight-obsidian gradient subtly tinted by the simulation's signature accent color.
 */
export function drawStudioBackdrop(
  gfx: Canvas2DLike,
  accentHex: string,
  pulse = 0
): void {
  const ctx = gfx.raw;
  const w = gfx.width;
  const h = gfx.height;
  const accent = hexToRgb(accentHex);

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, "#05070E");
  bg.addColorStop(0.55, "#090D19");
  bg.addColorStop(1, "#04060B");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle ambient radial halo centered behind the simulation stage
  const cx = w * 0.5;
  const cy = h * 0.5;
  const maxR = Math.max(w, h) * 0.58;
  const halo = ctx.createRadialGradient(cx, cy, maxR * 0.05, cx, cy, maxR);
  const alphaCenter = 0.11 + pulse * 0.08;
  halo.addColorStop(0, rgba(accent, alphaCenter));
  halo.addColorStop(0.45, rgba(accent, alphaCenter * 0.35));
  halo.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, w, h);

  ctx.restore();
}

/**
 * Draw a 3D-shaded glossy sphere with top-left specular highlight, vivid chroma body,
 * shaded lower rim, and optional soft Skia Gaussian outer glow.
 */
export function drawGlossySphere(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: RgbColor,
  opts?: {
    glow?: boolean;
    glowAlpha?: number;
    rimStroke?: boolean;
  }
): void {
  if (radius <= 0.4) return;
  const spec = lighten(color, 0.78);
  const mid = color;
  const rim = darken(color, 0.52);

  ctx.save();
  if (opts?.glow) {
    ctx.shadowColor = rgba(color, opts.glowAlpha ?? 0.55);
    ctx.shadowBlur = Math.max(6, radius * 0.75);
  }

  const grad = ctx.createRadialGradient(
    x - radius * 0.32,
    y - radius * 0.32,
    radius * 0.08,
    x,
    y,
    radius
  );
  grad.addColorStop(0, rgba(spec, 1));
  grad.addColorStop(0.38, rgba(mid, 1));
  grad.addColorStop(0.88, rgba(rim, 1));
  grad.addColorStop(1, rgba(darken(rim, 0.25), 1));

  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  if (opts?.rimStroke !== false && radius >= 5) {
    ctx.shadowBlur = 0;
    ctx.lineWidth = Math.max(0.8, Math.min(2.0, radius * 0.07));
    ctx.strokeStyle = rgba(lighten(color, 0.55), 0.36);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Draw a razor-smooth anti-aliased glowing ring using native Skia subpixel arc + Gaussian shadowBlur.
 */
export function drawLuminousRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  opts?: {
    color?: string;
    glowColor?: string;
    thickness?: number;
    glowBlur?: number;
    alpha?: number;
    startAngle?: number;
    endAngle?: number;
  }
): void {
  const color = opts?.color ?? "#EEF3FF";
  const glowColor = opts?.glowColor ?? "#5CE1E6";
  const thickness = opts?.thickness ?? 6;
  const glowBlur = opts?.glowBlur ?? 24;
  const alpha = opts?.alpha ?? 0.96;
  const startA = opts?.startAngle ?? 0;
  const endA = opts?.endAngle ?? Math.PI * 2;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Outer soft bloom pass
  if (glowBlur > 0) {
    ctx.shadowColor = glowColor;
    ctx.shadowBlur = glowBlur;
    ctx.strokeStyle = glowColor;
    ctx.lineWidth = thickness * 1.45;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, startA, endA);
    ctx.stroke();
  }

  // Crisp core pass
  ctx.shadowBlur = glowBlur * 0.25;
  ctx.strokeStyle = color;
  ctx.lineWidth = thickness;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, startA, endA);
  ctx.stroke();
  ctx.restore();
}

/**
 * Smooth quadratic ribbon trail for moving squares/balls/orbs.
 */
export function drawRibbonTrail(
  ctx: CanvasRenderingContext2D,
  points: readonly { x: number; y: number }[],
  color: RgbColor,
  maxWidth: number,
  maxAlpha = 0.55
): void {
  if (points.length < 2) return;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (let i = 1; i < points.length; i++) {
    const t = i / (points.length - 1);
    const p0 = points[i - 1]!;
    const p1 = points[i]!;
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.strokeStyle = rgba(color, maxAlpha * t * t);
    ctx.lineWidth = Math.max(1.0, maxWidth * t);
    ctx.stroke();
  }
  ctx.restore();
}
