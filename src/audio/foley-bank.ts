import fs from "node:fs";
import path from "node:path";

const ASSETS_SFX = path.resolve(import.meta.dirname, "../../assets/sfx");

export interface DecodedWav {
  sampleRate: number;
  left: Float32Array;
  right: Float32Array;
}

export function readWavFile(filePath: string): DecodedWav {
  const buf = fs.readFileSync(filePath);
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const bitsPerSample = buf.readUInt16LE(34);
  if (bitsPerSample !== 16) {
    throw new Error(`Expected 16-bit PCM WAV at ${filePath}, got ${bitsPerSample}-bit`);
  }
  // Locate 'data' chunk
  let offset = 12;
  let dataOffset = -1;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const sz = buf.readUInt32LE(offset + 4);
    if (id === "data") {
      dataOffset = offset + 8;
      dataSize = sz;
      break;
    }
    offset += 8 + sz;
  }
  if (dataOffset < 0) {
    throw new Error(`No data chunk in WAV ${filePath}`);
  }
  const bytesPerFrame = channels * 2;
  const frameCount = Math.floor(Math.min(dataSize, buf.length - dataOffset) / bytesPerFrame);
  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    const p = dataOffset + i * bytesPerFrame;
    const l = buf.readInt16LE(p) / 32768;
    const r = channels > 1 ? buf.readInt16LE(p + 2) / 32768 : l;
    left[i] = l;
    right[i] = r;
  }
  return { sampleRate, left, right };
}

export class FoleyBank {
  private readonly cache = new Map<string, DecodedWav[]>();
  private readonly rrIndex = new Map<string, number>();

  loadKit(kit: "wood-knock" | "glass-marble" | "felt-pop" | "soft-thud"): DecodedWav[] {
    const existing = this.cache.get(kit);
    if (existing) return existing;
    const items: DecodedWav[] = [];
    for (let i = 0; i < 5; i++) {
      const p = path.join(ASSETS_SFX, `${kit}-${i}.wav`);
      if (fs.existsSync(p)) items.push(readWavFile(p));
    }
    if (items.length === 0) {
      throw new Error(`Foley kit '${kit}' missing in ${ASSETS_SFX}. Run npm run setup-audio.`);
    }
    this.cache.set(kit, items);
    return items;
  }

  nextVariation(kit: "wood-knock" | "glass-marble" | "felt-pop" | "soft-thud"): {
    wav: DecodedWav;
    playbackRate: number;
  } {
    const items = this.loadKit(kit);
    const idx = this.rrIndex.get(kit) ?? 0;
    this.rrIndex.set(kit, (idx + 1) % items.length);
    // Subtle organic pitch humanization (+/- 2.5%)
    const rateOffset = ((idx % 3) - 1) * 0.025;
    return {
      wav: items[idx]!,
      playbackRate: 1 + rateOffset,
    };
  }

  loadSingle(name: "whoosh-transition" | "chime-complete"): DecodedWav {
    const cached = this.cache.get(name);
    if (cached) return cached[0]!;
    const p = path.join(ASSETS_SFX, `${name}.wav`);
    const wav = readWavFile(p);
    this.cache.set(name, [wav]);
    return wav;
  }
}
