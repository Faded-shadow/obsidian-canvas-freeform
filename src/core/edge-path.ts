import { BBox, Point, Side, sideNormal } from "./geometry";

export type EdgePathStyle = "curve" | "straight" | "elbow";

/** Length of Obsidian's arrow head polygon. */
const ARROW_LENGTH = 10.4;
const ELBOW_OFFSET = 24;

interface StyledPath {
  d: string;
  points: Point[];
  /** Arrow rotation in degrees using Obsidian's convention (0 = line arrives from below). */
  fromAngle: number;
  toAngle: number;
}

/** Rotation for an arrow head whose base points along `incoming` (unit vector away from the tip). */
export const arrowAngle = (incoming: Point): number => (Math.atan2(-incoming.x, incoming.y) * 180) / Math.PI;

const unit = (a: Point, b: Point): Point => {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
};

const fmt = (pts: Point[]) => pts.map((p, i) => `${i ? "L" : "M"}${round(p.x)} ${round(p.y)}`).join(" ");
const round = (v: number) => Math.round(v * 100) / 100;

/** True when an axis-aligned segment passes through the inside of a box. */
function segmentHitsBox(p: Point, q: Point, b: BBox): boolean {
  const inset = 1;
  const minX = Math.min(p.x, q.x);
  const maxX = Math.max(p.x, q.x);
  const minY = Math.min(p.y, q.y);
  const maxY = Math.max(p.y, q.y);
  return maxX > b.minX + inset && minX < b.maxX - inset && maxY > b.minY + inset && minY < b.maxY - inset;
}

function routeCost(pts: Point[], boxes: BBox[]): number {
  let cost = pts.length;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1];
    const q = pts[i];
    if (Math.hypot(q.x - p.x, q.y - p.y) < 0.01) continue;
    for (const b of boxes) if (segmentHitsBox(p, q, b)) cost += 100;
  }
  return cost;
}

/**
 * Orthogonal route between two side anchors. Tries the usual one- and two-bend shapes and
 * keeps the one with the fewest bends that does not cut through either node.
 */
function elbowPoints(a: Point, fromSide: Side, b: Point, toSide: Side, boxes: BBox[] = []): Point[] {
  const na = sideNormal(fromSide);
  const nb = sideNormal(toSide);
  const pa = { x: a.x + na.x * ELBOW_OFFSET, y: a.y + na.y * ELBOW_OFFSET };
  const pb = { x: b.x + nb.x * ELBOW_OFFSET, y: b.y + nb.y * ELBOW_OFFSET };
  const mx = (pa.x + pb.x) / 2;
  const my = (pa.y + pb.y) / 2;
  const fromH = fromSide === "left" || fromSide === "right";
  const toH = toSide === "left" || toSide === "right";
  const candidates: Point[][] = [
    fromH && toH ? [{ x: mx, y: pa.y }, { x: mx, y: pb.y }] : [],
    !fromH && !toH ? [{ x: pa.x, y: my }, { x: pb.x, y: my }] : [],
    [{ x: pb.x, y: pa.y }],
    [{ x: pa.x, y: pb.y }],
    [{ x: mx, y: pa.y }, { x: mx, y: pb.y }],
    [{ x: pa.x, y: my }, { x: pb.x, y: my }],
  ].filter((c) => c.length);
  let best: Point[] = [];
  let bestCost = Infinity;
  for (const mid of candidates) {
    const pts = [pa, ...mid, pb];
    const cost = routeCost(pts, boxes);
    if (cost < bestCost) {
      bestCost = cost;
      best = pts;
    }
  }
  const pts = [a, ...best, b];
  return pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) > 0.01);
}

/**
 * Builds a path between two side anchors. When an end has an arrow, the line stops at the
 * arrow base so the stroke does not poke through the tip.
 */
export function buildEdgePath(
  style: Exclude<EdgePathStyle, "curve">,
  a: Point,
  fromSide: Side,
  b: Point,
  toSide: Side,
  fromArrow: boolean,
  toArrow: boolean,
  boxes: BBox[] = [],
): StyledPath {
  const pts = style === "straight" ? [a, b] : elbowPoints(a, fromSide, b, toSide, boxes);
  const firstDir = unit(pts[0], pts[1]);
  const lastDir = unit(pts[pts.length - 1], pts[pts.length - 2]);
  const drawn = pts.map((p) => ({ ...p }));
  if (fromArrow) drawn[0] = { x: a.x + firstDir.x * ARROW_LENGTH, y: a.y + firstDir.y * ARROW_LENGTH };
  if (toArrow) drawn[drawn.length - 1] = { x: b.x + lastDir.x * ARROW_LENGTH, y: b.y + lastDir.y * ARROW_LENGTH };
  return { d: fmt(drawn), points: pts, fromAngle: arrowAngle(firstDir), toAngle: arrowAngle(lastDir) };
}

