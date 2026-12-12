/**
 * Plugin registry, minimal form (P-3; first part of ENG-6).
 * `registry.register("scene", id, plugin)`; one id per kind; a second registration of the same id
 * throws (a framework bug, not a user error). Later kinds (theme, post, ...) are added to PluginKinds.
 */
import type { z } from "zod";
import { MfError } from "../core/errors.js";
import type { MotionScene } from "../scenes/types.js";

export interface ScenePlugin {
  id: string;
  /** Builds a scene; params are already checked against `params` (or {} when there is none). */
  create: (params: Record<string, unknown>) => MotionScene;
  /** zod schema of the scene's --set params (SCE-1); absent for scenes without params yet. */
  params?: z.ZodObject<z.ZodRawShape>;
}

interface PluginKinds {
  scene: ScenePlugin;
}
export type PluginKind = keyof PluginKinds;

export class Registry {
  private readonly items: { [K in PluginKind]: Map<string, PluginKinds[K]> } = { scene: new Map() };

  register<K extends PluginKind>(kind: K, id: string, plugin: PluginKinds[K]): void {
    const map = this.items[kind];
    if (map.has(id)) {
      throw new MfError("E_REGISTRY_DUPLICATE", `${kind} "${id}" is registered twice`, `give the second ${kind} another id`);
    }
    if (plugin.id !== id) {
      throw new MfError("E_INTERNAL", `${kind} registered as "${id}" but its plugin id is "${plugin.id}"`, "make the two ids the same");
    }
    map.set(id, plugin);
  }

  get<K extends PluginKind>(kind: K, id: string): PluginKinds[K] | undefined {
    return this.items[kind].get(id);
  }

  ids(kind: PluginKind): string[] {
    return [...this.items[kind].keys()];
  }

  list<K extends PluginKind>(kind: K): PluginKinds[K][] {
    return [...this.items[kind].values()];
  }
}

/** The framework's one registry. */
export const registry = new Registry();
