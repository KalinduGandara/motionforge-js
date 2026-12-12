import { RpsArenaScene } from "./rps-arena.js";
import { BlockRaceScene } from "./block-race.js";
import { GearPinchScene } from "./gear-pinch.js";
import { OpticalSurfaceScene, HOLLOW_SPHERE, FOLDED_RIBBON } from "./optical-surface.js";
import { CellSplitScene } from "./cell-split.js";
import { ChaosPendulumsScene } from "./chaos-pendulums.js";
import { CoffeeCausticScene } from "./coffee-caustic.js";
import { EllipseFocusScene } from "./ellipse-focus.js";
import { EscapeRingsScene } from "./escape-rings.js";
import { ExponentialBossScene } from "./exponential-boss.js";
import { GaltonBoardScene } from "./galton-board.js";
import { GateDropScene } from "./gate-drop.js";
import { GrowingBallScene } from "./growing-ball.js";
import { HourglassPourScene } from "./hourglass-pour.js";
import { HydraulicPressScene } from "./hydraulic-press.js";
import { KatanaSlicerScene } from "./katana-slicer.js";
import { OrbSurvivorScene } from "./orb-survivor.js";
import { PendulumWaveScene } from "./pendulum-wave.js";
import { PiBlocksScene } from "./pi-blocks.js";
import { PolygonEvolutionScene } from "./polygon-evolution.js";
import { PrismSpiralScene } from "./prism-spiral.js";
import { SpirographBloomScene } from "./spirograph-bloom.js";
import { SwarmRaceScene } from "./swarm-race.js";
import type { MotionScene } from "./types.js";
import { resolveSceneParams } from "./params.js";

/** Params are already checked by resolveSceneParams (scenes without a schema get {}). */
export type SceneFactory = (params: Record<string, unknown>) => MotionScene;

export const SCENE_REGISTRY: Record<string, SceneFactory> = {
  "hollow-sphere": () => new OpticalSurfaceScene(HOLLOW_SPHERE),
  "folded-rainbow-ribbon": () => new OpticalSurfaceScene(FOLDED_RIBBON),
  "rps-arena": () => new RpsArenaScene(),
  "gear-pinch": () => new GearPinchScene(),
  "block-race": (p) => new BlockRaceScene(p),
  "katana-slicer": () => new KatanaSlicerScene(),
  "hydraulic-press": () => new HydraulicPressScene(),
  "coffee-caustic": () => new CoffeeCausticScene(),
  "ellipse-focus": () => new EllipseFocusScene(),
  "cell-split": () => new CellSplitScene(),
  "pi-blocks": () => new PiBlocksScene(),
  "growing-ball": () => new GrowingBallScene(),
  "pendulum-wave": () => new PendulumWaveScene(),
  "galton-board": () => new GaltonBoardScene(),
  "escape-rings": (p) => new EscapeRingsScene(p),
  "polygon-evolution": () => new PolygonEvolutionScene(),
  "chaos-pendulums": () => new ChaosPendulumsScene(),
  "spirograph-bloom": () => new SpirographBloomScene(),
  "hourglass-pour": () => new HourglassPourScene(),
  "prism-spiral": () => new PrismSpiralScene(),
  "orb-survivor": (p) => new OrbSurvivorScene(p),
  "exponential-boss": (p) => new ExponentialBossScene(p),
  "swarm-race": () => new SwarmRaceScene(),
  "gate-drop": (p) => new GateDropScene(p),
};

/** Creates a scene; params are checked against its schema (SCE-1) and throw SceneParamError when bad. */
export function createScene(sceneId: string, params: Record<string, unknown> = {}): MotionScene {
  const factory = SCENE_REGISTRY[sceneId];
  if (!factory) {
    throw new Error(
      `Unknown motionforge-js scene '${sceneId}'. Available: ${Object.keys(SCENE_REGISTRY).join(", ")}`
    );
  }
  return factory(resolveSceneParams(sceneId, params));
}

export function listScenes(): Array<{ id: string; title: string; defaultHook: string; accentColor: string }> {
  return Object.values(SCENE_REGISTRY).map((fn) => {
    const s = fn({});
    return {
      id: s.id,
      title: s.title,
      defaultHook: s.defaultHook,
      accentColor: s.accentColor,
    };
  });
}
