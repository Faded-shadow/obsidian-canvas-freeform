import { pointToPolylineDistance } from "@spatial-atlas/engine";
import { BBox, Point, pointInPolygon } from "./geometry";

export type DrawTool = "pen" | "marker" | "eraser" | "lasso";

export interface Stroke {
  tool: "pen" | "marker";
  color: string;
  width: number;
  points: Point[];
}

export const DRAW_COLORS = ["#1e1e1e", "#2563eb", "#e03131", "#2f9e44", "#f08c00", "#9c36b5"];

export const TOOL_WIDTH: Record<Stroke["tool"], number> = { pen: 3, marker: 16 };
export const MARKER_OPACITY = 0.35;

const r = (v: number) => Math.round(v * 10) / 10;

/** Drops points that are closer than `minDist` to the previous kept point. */
export function simplify(points: Point[], minDist = 1.5): Point[] {
  if (points.length < 3) return points;
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const p = out[out.length - 1];
    if (Math.hypot(points[i].x - p.x, points[i].y - p.y) >= minDist) out.push(points[i]);
  }
  out.push(points[points.length - 1]);
  return out;
}

/** Smooth path through the points using quadratic curves between midpoints. */
export function strokePath(points: Point[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) {
    const p = points[0];
    return `M${r(p.x)} ${r(p.y)} L${r(p.x + 0.1)} ${r(p.y)}`;
  }
  let d = `M${r(points[0].x)} ${r(points[0].y)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const n = points[i + 1];
    d += ` Q${r(p.x)} ${r(p.y)} ${r((p.x + n.x) / 2)} ${r((p.y + n.y) / 2)}`;
  }
  const last = points[points.length - 1];
  return `${d} L${r(last.x)} ${r(last.y)}`;
}

export function strokesBBox(strokes: Stroke[]): BBox | null {
  let b: BBox | null = null;
  for (const s of strokes) {
    const pad = s.width / 2 + 2;
    for (const p of s.points) {
      if (!b) b = { minX: p.x - pad, minY: p.y - pad, maxX: p.x + pad, maxY: p.y + pad };
      else {
        b.minX = Math.min(b.minX, p.x - pad);
        b.minY = Math.min(b.minY, p.y - pad);
        b.maxX = Math.max(b.maxX, p.x + pad);
        b.maxY = Math.max(b.maxY, p.y + pad);
      }
    }
  }
  return b;
}

export const translateStrokes = (strokes: Stroke[], dx: number, dy: number): Stroke[] =>
  strokes.map((s) => ({ ...s, points: s.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) }));

/** Removes every stroke that passes within `radius` of the point. */
export function eraseAt(strokes: Stroke[], p: Point, radius: number): Stroke[] {
  return strokes.filter((s) => pointToPolylineDistance(p, s.points) > radius + s.width / 2);
}

/** Indices of strokes whose points mostly fall inside the lasso polygon. */
export function lassoSelect(strokes: Stroke[], polygon: Point[]): number[] {
  if (polygon.length < 3) return [];
  const out: number[] = [];
  strokes.forEach((s, i) => {
    const inside = s.points.filter((p) => pointInPolygon(p, polygon)).length;
    if (inside / s.points.length >= 0.6) out.push(i);
  });
  return out;
}

function strokeSvg(s: Stroke): string {
  const opacity = s.tool === "marker" ? ` stroke-opacity="${MARKER_OPACITY}"` : "";
  return `<path d="${strokePath(s.points)}" fill="none" stroke="${s.color}" stroke-width="${s.width}" stroke-linecap="round" stroke-linejoin="round"${opacity}/>`;
}

const METADATA_ID = "canvas-freeform-strokes";

/**
 * Serialises strokes into a standalone SVG whose origin is the strokes' bounding box.
 * The raw strokes are kept in <metadata> so the drawing can be edited again.
 */
export function strokesToSvg(strokes: Stroke[]): { svg: string; bbox: BBox } | null {
  const bbox = strokesBBox(strokes);
  if (!bbox) return null;
  const local = translateStrokes(strokes, -bbox.minX, -bbox.minY);
  const w = Math.ceil(bbox.maxX - bbox.minX);
  const h = Math.ceil(bbox.maxY - bbox.minY);
  const json = JSON.stringify(local.map((s) => ({ ...s, points: s.points.map((p) => [r(p.x), r(p.y)]) })));
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<metadata id="${METADATA_ID}">${escapeXml(json)}</metadata>` +
    local.map(strokeSvg).join("") +
    `</svg>`;
  return { svg, bbox };
}

/** Reads strokes back from an SVG produced by strokesToSvg. Coordinates are local to the SVG. */
export function parseDrawingSvg(svg: string): Stroke[] | null {
  const m = svg.match(new RegExp(`<metadata id="${METADATA_ID}">([\\s\\S]*?)</metadata>`));
  if (!m) return null;
  try {
    const raw = JSON.parse(unescapeXml(m[1])) as Array<Omit<Stroke, "points"> & { points: [number, number][] }>;
    return raw.map((s) => ({ ...s, points: s.points.map(([x, y]) => ({ x, y })) }));
  } catch {
    return null;
  }
}

export const escapeXml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const unescapeXml = (s: string): string =>
  s.replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
