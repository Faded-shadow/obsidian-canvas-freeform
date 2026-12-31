import { computePinchViewport } from "@spatial-atlas/engine";

export interface Point {
  x: number;
  y: number;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface IdRect extends Rect {
  id: string;
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export type Side = "top" | "right" | "bottom" | "left";

export interface DirectedEdgeRef {
  from: string;
  to: string;
}

export const toBBox = (r: Rect): BBox => ({ minX: r.x, minY: r.y, maxX: r.x + r.width, maxY: r.y + r.height });

export function unionBBox(boxes: BBox[]): BBox | null {
  if (boxes.length === 0) return null;
  return boxes.reduce((a, b) => ({
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  }));
}

export const bboxFromPoints = (a: Point, b: Point): BBox => ({
  minX: Math.min(a.x, b.x),
  minY: Math.min(a.y, b.y),
  maxX: Math.max(a.x, b.x),
  maxY: Math.max(a.y, b.y),
});

export const intersects = (a: BBox, b: BBox): boolean =>
  a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;

export const containsBBox = (outer: BBox, inner: BBox): boolean =>
  inner.minX >= outer.minX && inner.maxX <= outer.maxX && inner.minY >= outer.minY && inner.maxY <= outer.maxY;

export const center = (b: BBox): Point => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });

export const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

export const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function sideAnchor(b: BBox, side: Side): Point {
  const c = center(b);
  switch (side) {
    case "top":
      return { x: c.x, y: b.minY };
    case "bottom":
      return { x: c.x, y: b.maxY };
    case "left":
      return { x: b.minX, y: c.y };
    case "right":
      return { x: b.maxX, y: c.y };
  }
}

export const sideNormal = (side: Side): Point =>
  side === "top" ? { x: 0, y: -1 } : side === "bottom" ? { x: 0, y: 1 } : side === "left" ? { x: -1, y: 0 } : { x: 1, y: 0 };

export const oppositeSide = (side: Side): Side =>
  side === "top" ? "bottom" : side === "bottom" ? "top" : side === "left" ? "right" : "left";

/** Side of `from` that faces `to`, judged by the direction between their centers. */
export function facingSide(from: BBox, to: BBox): Side {
  const a = center(from);
  const b = center(to);
  const dx = (b.x - a.x) / Math.max(1, from.maxX - from.minX + to.maxX - to.minX);
  const dy = (b.y - a.y) / Math.max(1, from.maxY - from.minY + to.maxY - to.minY);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "bottom" : "top";
}

export type AlignKind = "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom";

/** New top-left positions that align every rect to the selection bounds. */
export function alignRects(rects: IdRect[], kind: AlignKind): Map<string, Point> {
  const out = new Map<string, Point>();
  const bounds = unionBBox(rects.map(toBBox));
  if (!bounds || rects.length < 2) return out;
  const c = center(bounds);
  for (const r of rects) {
    let { x, y } = r;
    if (kind === "left") x = bounds.minX;
    if (kind === "right") x = bounds.maxX - r.width;
    if (kind === "hcenter") x = c.x - r.width / 2;
    if (kind === "top") y = bounds.minY;
    if (kind === "bottom") y = bounds.maxY - r.height;
    if (kind === "vcenter") y = c.y - r.height / 2;
    out.set(r.id, { x, y });
  }
  return out;
}

/** Equal gaps between neighbours along an axis; the outermost rects stay put. */
export function distributeRects(rects: IdRect[], axis: "h" | "v"): Map<string, Point> {
  const out = new Map<string, Point>();
  if (rects.length < 3) return out;
  const pos = (r: Rect) => (axis === "h" ? r.x : r.y);
  const size = (r: Rect) => (axis === "h" ? r.width : r.height);
  const sorted = [...rects].sort((a, b) => pos(a) + size(a) / 2 - (pos(b) + size(b) / 2));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const span = pos(last) + size(last) - pos(first);
  const total = sorted.reduce((s, r) => s + size(r), 0);
  const gap = (span - total) / (sorted.length - 1);
  let cursor = pos(first);
  for (const r of sorted) {
    out.set(r.id, axis === "h" ? { x: cursor, y: r.y } : { x: r.x, y: cursor });
    cursor += size(r) + gap;
  }
  return out;
}

export interface Guide {
  axis: "x" | "y";
  /** Fixed coordinate of the guide line. */
  at: number;
  from: number;
  to: number;
}

interface SnapResult {
  dx: number;
  dy: number;
  guides: Guide[];
}

/**
 * Snaps a moving box to edges and centers of other boxes.
 * Returns the correction to add to the box position and the guides to draw.
 */
export function snapToObjects(moving: BBox, others: BBox[], threshold: number): SnapResult {
  const mx = [moving.minX, (moving.minX + moving.maxX) / 2, moving.maxX];
  const my = [moving.minY, (moving.minY + moving.maxY) / 2, moving.maxY];
  let bestX: { d: number; at: number } | null = null;
  let bestY: { d: number; at: number } | null = null;
  for (const o of others) {
    const ox = [o.minX, (o.minX + o.maxX) / 2, o.maxX];
    const oy = [o.minY, (o.minY + o.maxY) / 2, o.maxY];
    for (const a of mx)
      for (const b of ox) {
        const d = b - a;
        if (Math.abs(d) <= threshold && (!bestX || Math.abs(d) < Math.abs(bestX.d))) bestX = { d, at: b };
      }
    for (const a of my)
      for (const b of oy) {
        const d = b - a;
        if (Math.abs(d) <= threshold && (!bestY || Math.abs(d) < Math.abs(bestY.d))) bestY = { d, at: b };
      }
  }
  const dx = bestX?.d ?? 0;
  const dy = bestY?.d ?? 0;
  const snapped: BBox = { minX: moving.minX + dx, maxX: moving.maxX + dx, minY: moving.minY + dy, maxY: moving.maxY + dy };
  const guides: Guide[] = [];
  const eps = 0.5;
  if (bestX) {
    const at = bestX.at;
    const hits = others.filter((o) => [o.minX, (o.minX + o.maxX) / 2, o.maxX].some((v) => Math.abs(v - at) < eps));
    const ys = [snapped.minY, snapped.maxY, ...hits.flatMap((o) => [o.minY, o.maxY])];
    guides.push({ axis: "x", at, from: Math.min(...ys), to: Math.max(...ys) });
  }
  if (bestY) {
    const at = bestY.at;
    const hits = others.filter((o) => [o.minY, (o.minY + o.maxY) / 2, o.maxY].some((v) => Math.abs(v - at) < eps));
    const xs = [snapped.minX, snapped.maxX, ...hits.flatMap((o) => [o.minX, o.maxX])];
    guides.push({ axis: "y", at, from: Math.min(...xs), to: Math.max(...xs) });
  }
  return { dx, dy, guides };
}

export const snapToGrid = (v: number, grid: number): number => Math.round(v / grid) * grid;

export function pointInPolygon(p: Point, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

/**
 * Coordinate adapter over `@spatial-atlas/engine`'s `computePinchViewport`:
 * converts center-relative offset `(offsetX, offsetY)` into Obsidian Canvas center `(x, y)`.
 */
export function pinchViewport(
  anchor: Point,
  startScale: number,
  startDist: number,
  dist: number,
  screenMid: Point,
  viewCenter: Point,
  minScale: number,
  maxScale: number,
): { x: number; y: number; scale: number } {
  const v = computePinchViewport(
    anchor,
    startScale,
    startDist,
    dist,
    { x: screenMid.x - viewCenter.x, y: screenMid.y - viewCenter.y },
    0,
    0,
    minScale,
    maxScale,
  );
  return {
    x: -v.offsetX / v.scale || 0,
    y: -v.offsetY / v.scale || 0,
    scale: v.scale,
  };
}
