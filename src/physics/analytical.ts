export interface Vec2 {
  x: number;
  y: number;
}

/** Exact ray intersection against circle centered at origin of radius r from interior point (ox, oy). */
export function rayCircleIntersection(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  r: number
): { x: number; y: number; t: number } {
  const b = 2 * (ox * dx + oy * dy);
  const c = ox * ox + oy * oy - r * r;
  const disc = Math.max(0, b * b - 4 * c);
  const t = Math.max(1e-4, (-b + Math.sqrt(disc)) * 0.5);
  return { x: ox + dx * t, y: oy + dy * t, t };
}

/** Exact positive ray intersection with axis-aligned ellipse (x/a)^2 + (y/b)^2 = 1. */
export function rayEllipseIntersection(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  a: number,
  b: number
): { x: number; y: number; t: number } {
  const ia2 = 1 / (a * a);
  const ib2 = 1 / (b * b);
  const qa = dx * dx * ia2 + dy * dy * ib2;
  const qb = 2 * (ox * dx * ia2 + oy * dy * ib2);
  const qc = ox * ox * ia2 + oy * oy * ib2 - 1;
  const disc = Math.max(0, qb * qb - 4 * qa * qc);
  const t = Math.max(1e-4, (-qb + Math.sqrt(disc)) / Math.max(1e-9, 2 * qa));
  return { x: ox + dx * t, y: oy + dy * t, t };
}

/** Reflect direction vector (dx, dy) across unit normal (nx, ny). */
export function reflectVec(dx: number, dy: number, nx: number, ny: number): Vec2 {
  const dot = dx * nx + dy * ny;
  return {
    x: dx - 2 * dot * nx,
    y: dy - 2 * dot * ny,
  };
}
