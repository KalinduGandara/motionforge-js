import { RenderConfigSchema } from "../core/config.js";
import { SeededRNG } from "../core/rng.js";
import { drawChannelFrame } from "../render/channel-theme.js";
import { UnifiedCanvasContext } from "../render/renderer.js";
import { createScene, listScenes } from "../scenes/index.js";
import type { MotionScene } from "../scenes/types.js";

const canvas = document.getElementById("stageCanvas") as HTMLCanvasElement;
const sceneSelect = document.getElementById("sceneSelect") as HTMLSelectElement;
const aspectSelect = document.getElementById("aspectSelect") as HTMLSelectElement;
const seedInput = document.getElementById("seedInput") as HTMLInputElement;
const restartBtn = document.getElementById("restartBtn") as HTMLButtonElement;
const statLine = document.getElementById("statLine") as HTMLDivElement;

for (const s of listScenes()) {
  const opt = document.createElement("option");
  opt.value = s.id;
  opt.textContent = s.title;
  sceneSelect.appendChild(opt);
}

let activeScene: MotionScene | null = null;
let rafId = 0;

async function start(): Promise<void> {
  if (rafId) cancelAnimationFrame(rafId);
  activeScene?.dispose?.();

  const isPortrait = aspectSelect.value === "9:16";
  canvas.width = isPortrait ? 540 : 960;
  canvas.height = isPortrait ? 960 : 540;

  const scene = createScene(sceneSelect.value);
  activeScene = scene;
  const seed = Number(seedInput.value || 42);
  const cfg = RenderConfigSchema.parse({
    width: isPortrait ? 1080 : 1920,
    height: isPortrait ? 1920 : 1080,
    seed,
  });

  const gfx = new UnifiedCanvasContext(
    canvas.width,
    canvas.height,
    canvas.getContext("2d")!
  );
  await scene.setup({
    config: cfg,
    rng: new SeededRNG(seed),
    viewWidth: isPortrait ? 1080 : 1920,
    viewHeight: isPortrait ? 1920 : 1080,
    emitAudio: () => {},
  });

  let simTime = 0;
  const dt = 1 / 120;
  const loop = (): void => {
    for (let k = 0; k < 2; k++) {
      simTime += dt;
      scene.step(dt, simTime);
    }
    scene.draw(gfx, simTime);
    if (isPortrait) drawChannelFrame(gfx, scene);
    const snap = scene.getSnapshot();
    statLine.textContent = `${simTime.toFixed(1)}s | ${snap.metricLabel}`;
    if (!snap.isComplete) {
      rafId = requestAnimationFrame(loop);
    }
  };
  rafId = requestAnimationFrame(loop);
}

restartBtn.addEventListener("click", () => void start());
sceneSelect.addEventListener("change", () => void start());
aspectSelect.addEventListener("change", () => void start());
void start();
