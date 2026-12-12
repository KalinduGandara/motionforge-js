import type { Canvas2DLike } from "./renderer.js";
import type { MotionScene } from "../scenes/types.js";

export const theme = {
  bg: "#080D18",
  cyan: "#55DFE6",
  coral: "#FF896E",
  lilac: "#AD99FF",
  ink: "#F6F2E8",
  muted: "#A6B7C6",
} as const;

/** Portrait channel furniture in a 1080 x 1920 design space. */
export function drawChannelFrame(gfx: Canvas2DLike, scene: MotionScene): void {
  const c = gfx.raw;
  c.save();
  c.setTransform(gfx.width / 1080, 0, 0, gfx.height / 1920, 0, 0);
  c.globalAlpha = 1;
  c.globalCompositeOperation = "source-over";
  c.textAlign = "left";
  c.textBaseline = "alphabetic";
  c.shadowBlur = 0;

  c.strokeStyle = theme.cyan;
  c.lineWidth = 3;
  for (const x of [100, 117]) {
    c.beginPath();
    c.ellipse(x, 263, 15, 9, -Math.PI / 4, 0, Math.PI * 2);
    c.stroke();
  }
  c.fillStyle = theme.cyan;
  c.font = '700 28px "Outfit", sans-serif';
  c.fillText("KINETIC LOOPS", 148, 273);

  const hook = scene.defaultHook.replaceAll("**", "");
  let size = 64;
  c.font = `700 ${size}px "Outfit", sans-serif`;
  while (size > 36 && c.measureText(hook).width > 862) {
    c.font = `700 ${--size}px "Outfit", sans-serif`;
  }
  c.fillStyle = theme.ink;
  c.fillText(hook, 80, 365, 862);

  const metric = scene.getSnapshot().metricLabel;
  if (metric) {
    c.fillStyle = theme.cyan;
    c.fillRect(82, 1499, 5, 34);
    c.fillStyle = theme.ink;
    c.font = '700 34px "Outfit", sans-serif';
    c.fillText(metric, 108, 1529, 786);
  }
  c.restore();
}
