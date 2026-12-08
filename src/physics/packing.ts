export interface CircleLike {
  x: number;
  y: number;
  radius: number;
}

/**
 * Random 2D disc packing saturates cleanly around 0.78-0.82 (hexagonal limit is pi/(2*sqrt(3)) ~= 0.9069).
 * Reporting eta / 0.78 gives an intuitive 0.0 -> 1.0 visual fullness gauge.
 */
export const RANDOM_PACKING_SATURATION = 0.78;

export function computeCircleAreaDensity(
  balls: readonly CircleLike[],
  arenaAreaPx2: number
): number {
  if (arenaAreaPx2 <= 0 || balls.length === 0) return 0;
  let sumArea = 0;
  for (const b of balls) {
    sumArea += Math.PI * b.radius * b.radius;
  }
  return Math.min(1.0, sumArea / arenaAreaPx2);
}

export interface ContainerFillStats {
  /** Raw circle area / arena area (eta). */
  areaDensity: number;
  /** Normalized 0..1 visual fullness relative to realistic 2D packing saturation (0.78). */
  fillRatio: number;
  /** Vertical reach progress [0..1] from bottomY up to targetTopY. */
  heightRatio: number;
  /** True only when the container is genuinely visually full! */
  isTrulyFull: boolean;
}

export function evaluateContainerFill(
  balls: readonly CircleLike[],
  opts: {
    arenaAreaPx2: number;
    bottomY: number;
    targetTopY: number;
    /** Minimum raw eta required before FULL can ever trigger (default 0.70). */
    minAreaDensity?: number;
    /** Minimum height reach required before FULL triggers (default 0.88). */
    minHeightRatio?: number;
  }
): ContainerFillStats {
  const eta = computeCircleAreaDensity(balls, opts.arenaAreaPx2);
  const fillFromArea = Math.min(1.0, eta / RANDOM_PACKING_SATURATION);

  const spanY = Math.max(1, opts.bottomY - opts.targetTopY);
  let highestTopY = opts.bottomY;
  // Require at least a small cluster near the top (90th percentile highest balls) so 1 bouncing ball doesn't spoof height
  if (balls.length >= 6) {
    const tops = balls.map((b) => b.y - b.radius).sort((a, b) => a - b);
    const idx = Math.min(tops.length - 1, Math.max(0, Math.floor(tops.length * 0.04)));
    highestTopY = tops[idx]!;
  } else if (balls.length > 0) {
    highestTopY = Math.min(...balls.map((b) => b.y - b.radius));
  }

  const heightRatio = Math.max(0, Math.min(1, (opts.bottomY - highestTopY) / spanY));
  const combinedFill = Math.min(1.0, fillFromArea * 0.72 + heightRatio * 0.28);

  const minEta = opts.minAreaDensity ?? 0.70;
  const minHeight = opts.minHeightRatio ?? 0.88;
  const isTrulyFull = eta >= minEta && heightRatio >= minHeight;

  return {
    areaDensity: eta,
    fillRatio: isTrulyFull ? 1.0 : Math.min(0.99, combinedFill),
    heightRatio,
    isTrulyFull,
  };
}
