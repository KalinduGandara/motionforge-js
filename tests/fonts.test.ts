import fs from "node:fs";
import path from "node:path";
import { FontLibrary } from "skia-canvas";
import { describe, expect, it } from "vitest";
import { BUNDLED_FONTS, registerBundledFonts } from "../src/render/fonts.js";

const SRC = path.join(import.meta.dirname, "..", "src");

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? tsFiles(path.join(dir, e.name)) : e.name.endsWith(".ts") ? [path.join(dir, e.name)] : [],
  );
}

describe("bundled fonts (decision 32)", () => {
  // The bundled files exist and skia-canvas knows both families after registration.
  it("registers Outfit and JetBrains Mono", () => {
    registerBundledFonts();
    for (const family of Object.keys(BUNDLED_FONTS)) expect(FontLibrary.has(family), family).toBe(true);
  });

  // Known bug guard: Skia text must never name an OS font again (unclear licence, differs per OS).
  it("every canvas font in src/ starts with a bundled family", () => {
    const allowed = Object.keys(BUNDLED_FONTS);
    const bad: string[] = [];
    for (const file of tsFiles(SRC)) {
      const text = fs.readFileSync(file, "utf-8");
      for (const m of text.matchAll(/\.font\s*=\s*([`'"])(.*?)\1/g)) {
        const family = m[2].replace(/^.*?px\s+/, "").split(",")[0].trim().replace(/^["']|["']$/g, "");
        if (!allowed.includes(family)) bad.push(`${path.relative(SRC, file)}: ${m[2]}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
