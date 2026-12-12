/**
 * Bundled fonts for Skia scene text (decision 32). Scenes must not depend on OS fonts: their
 * licence for published video is unclear, and Mac and Windows would draw different fonts.
 * Files live in assets/fonts/ (SIL OFL 1.1, licence texts beside them; registry/licences.json).
 */
import fs from "node:fs";
import path from "node:path";
import { FontLibrary } from "skia-canvas";

const FONT_DIR = path.resolve(import.meta.dirname, "..", "..", "assets", "fonts");

export const BUNDLED_FONTS: Record<string, string[]> = {
  Outfit: ["outfit/Outfit-Bold.ttf", "outfit/Outfit-ExtraBold.ttf"],
  "JetBrains Mono": ["jetbrains-mono/JetBrainsMono-Bold.ttf", "jetbrains-mono/JetBrainsMono-ExtraBold.ttf"],
};

let registered = false;

/** Register the bundled fonts with skia-canvas once. Throws if a font file is missing. */
export function registerBundledFonts(): void {
  if (registered) return;
  const families: Record<string, string[]> = {};
  for (const [family, files] of Object.entries(BUNDLED_FONTS)) {
    families[family] = files.map((f) => {
      const p = path.join(FONT_DIR, f);
      if (!fs.existsSync(p)) throw new Error(`bundled font missing: ${p} (see registry/licences.json)`);
      return p;
    });
  }
  FontLibrary.use(families);
  registered = true;
}
