import { normalizePath, type App } from "obsidian";
import type { CanvasEdgeData } from "obsidian/canvas";
import { findNearestEdge } from "@spatial-atlas/engine";
import { Canvas, CanvasEdge, CanvasElement, CanvasNode, isEdge, isGroup } from "./canvas-types";
import {
  BBox, DirectedEdgeRef, Point, Side, center, clamp, containsBBox, distance, intersects, midpoint, pinchViewport,
  sideNormal, toBBox, unionBBox,
} from "./core/geometry";
import { newId } from "./core/scenes";

export const MIN_SCALE = 1 / 16;
export const MAX_SCALE = 2;

export const selectedNodes = (c: Canvas): CanvasNode[] => [...c.selection].filter((e): e is CanvasNode => !isEdge(e));
export const selectedEdges = (c: Canvas): CanvasEdge[] => [...c.selection].filter(isEdge);
export const isLocked = (n: CanvasNode): boolean => n.unknownData?.cpLocked === true;
export const canvasDirectedEdges = (c: Canvas): DirectedEdgeRef[] =>
  [...c.edges.values()].map((e) => ({ from: e.from.node.id, to: e.to.node.id }));

export function selectionBBox(c: Canvas): BBox | null {
  return unionBBox([...c.selection].map((e) =>
    !isEdge(e) ? e.getBBox() : unionBBox(edgePoints(e).map((p) => ({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y })))!,
  ));
}

export const viewRect = (c: Canvas): DOMRect => c.wrapperEl.getBoundingClientRect();

export const toScreen = (c: Canvas, p: Point, rect = viewRect(c)): Point => ({
  x: rect.left + rect.width / 2 + (p.x - c.x) * c.scale, y: rect.top + rect.height / 2 + (p.y - c.y) * c.scale,
});

export const toCanvas = (c: Canvas, client: Point, rect = viewRect(c)): Point => ({
  x: c.x + (client.x - rect.left - rect.width / 2) / c.scale, y: c.y + (client.y - rect.top - rect.height / 2) / c.scale,
});

export const setView = (c: Canvas, x: number, y: number, scale: number): void =>
  c.setViewport(x, y, Math.log2(clamp(scale, MIN_SCALE, MAX_SCALE)));

/** Animated move to a viewport, using Obsidian's own easing. */
export function animateView(c: Canvas, x: number, y: number, zoom: number): void {
  c.tx = x; c.ty = y; c.tZoom = zoom; c.zoomCenter = null;
  c.markViewportChanged();
}

export interface CanvasPinchState { anchor: Point; scale: number; dist: number }

/** Captures initial two-finger anchor, scale, and finger distance in client/canvas space. */
export function beginCanvasPinch(c: Canvas, points: Iterable<Point>): CanvasPinchState | null {
  const [a, b] = points;
  if (!a || !b || ![a.x, a.y, b.x, b.y].every(Number.isFinite)) return null;
  return { anchor: toCanvas(c, midpoint(a, b)), scale: c.scale, dist: distance(a, b) };
}

/** Applies a two-finger pinch/pan frame to `c`, keeping `state.anchor` fixed under the fingers. */
export function applyCanvasPinch(c: Canvas, state: CanvasPinchState, points: Iterable<Point>): boolean {
  const [a, b] = points;
  if (!a || !b || ![a.x, a.y, b.x, b.y].every(Number.isFinite)) return false;
  const r = viewRect(c);
  const v = pinchViewport(
    state.anchor, state.scale, state.dist, distance(a, b), midpoint(a, b),
    { x: r.left + r.width / 2, y: r.top + r.height / 2 }, MIN_SCALE, MAX_SCALE,
  );
  setView(c, v.x, v.y, v.scale);
  return true;
}

export function nodeFromTarget(c: Canvas, target: EventTarget | null): CanvasNode | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest(".canvas-node");
  if (!el) return null;
  for (const n of c.nodes.values()) if (n.nodeEl === el) return n;
  return null;
}

export function edgeFromTarget(c: Canvas, target: EventTarget | null): CanvasEdge | null {
  if (!(target instanceof Element)) return null;
  for (const e of c.edges.values()) if (e.lineGroupEl.contains(target) || e.lineEndGroupEl.contains(target)) return e;
  return null;
}

/** Polyline approximation of an edge's displayed path in canvas coordinates. */
export function edgePoints(e: CanvasEdge, samples = 16): Point[] {
  const path = e.path.display;
  try {
    const len = path.getTotalLength();
    if (len > 0) {
      const pts: Point[] = [];
      for (let i = 0; i <= samples; i++) {
        const p = path.getPointAtLength((len * i) / samples);
        pts.push({ x: p.x, y: p.y });
      }
      return pts;
    }
  } catch {
    /* not rendered */
  }
  return [e.bezier?.from ?? { x: 0, y: 0 }, e.bezier?.to ?? { x: 0, y: 0 }];
}

/** Closest edge within `radius` (canvas units) of a canvas point. */
export function edgeNear(c: Canvas, p: Point, radius: number): CanvasEdge | null {
  const paths = [...c.edges.values()].map((edge) => ({ edge, points: edgePoints(edge) }));
  return findNearestEdge(p, paths, radius)?.edge ?? null;
}

/** Nodes moved together with the selection: groups carry the nodes inside them. */
export function dragSet(c: Canvas, nodes: CanvasNode[]): CanvasNode[] {
  const set = new Set<CanvasNode>();
  for (const n of nodes) {
    set.add(n);
    if (isGroup(n)) for (const m of c.getContainingNodes(n.getBBox())) set.add(m);
  }
  return [...set].filter((n) => !isLocked(n));
}

/** Nodes hit by a marquee box: anything it touches, groups only when fully enclosed. */
export function marqueeHits(c: Canvas, box: BBox): CanvasNode[] {
  return [...c.nodes.values()].filter((n) => {
    const b = n.getBBox();
    return isGroup(n) ? containsBBox(box, b) : intersects(b, box);
  });
}

export function setSelection(c: Canvas, els: Iterable<CanvasElement>): void {
  const list = [...els];
  c.updateSelection(() => {
    c.selection.clear();
    for (const e of list) c.selection.add(e);
  });
}

export function createEdge(
  c: Canvas, from: CanvasNode, fromSide: Side, to: CanvasNode, toSide: Side,
  extra: Partial<CanvasEdgeData> & Record<string, unknown> = {},
): CanvasEdge | null {
  const id = newId();
  c.importData({ nodes: [], edges: [{ id, fromNode: from.id, fromSide, toNode: to.id, toSide, ...extra }] });
  c.requestSave();
  return c.edges.get(id) ?? null;
}

/** Sets or clears a custom field that is stored alongside the node/edge in the .canvas file. */
export function setExtra(el: CanvasElement, key: string, value: unknown): void {
  if (!el.unknownData) el.unknownData = {};
  if (value === undefined || value === null || value === false) delete el.unknownData[key];
  else el.unknownData[key] = value;
}

/** Copies the selection with fresh ids, offset by `offset`, and selects the copies. */
export function duplicateSelection(c: Canvas, offset = 30): void {
  const data = c.getSelectionData();
  if (!data.nodes.length) return;
  const ids = new Map<string, string>();
  const nodes = data.nodes.map((n) => {
    const id = newId();
    ids.set(n.id, id);
    return { ...n, id, x: n.x + offset, y: n.y + offset };
  });
  const edges = data.edges
    .filter((e) => ids.has(e.fromNode) && ids.has(e.toNode))
    .map((e) => ({ ...e, id: newId(), fromNode: ids.get(e.fromNode)!, toNode: ids.get(e.toNode)! }));
  c.importData({ nodes, edges });
  setSelection(c, nodes.map((n) => c.nodes.get(n.id)).filter((n): n is CanvasNode => !!n));
  c.requestSave();
}

export function bringToFront(c: Canvas, nodes: CanvasNode[]): void {
  [...nodes].sort((a, b) => a.zIndex - b.zIndex).forEach((n) => n.updateZIndex());
  c.requestSave();
}

export function sendToBack(c: Canvas, nodes: CanvasNode[]): void {
  const chosen = new Set(nodes);
  let min = Math.min(...[...c.nodes.values()].map((n) => n.zIndex));
  [...nodes].sort((a, b) => b.zIndex - a.zIndex).forEach((n) => {
    n.zIndex = --min;
    n.renderZIndex();
  });
  for (const n of c.nodes.values()) if (!chosen.has(n) && isGroup(n) && n.zIndex > min) {
    n.zIndex = --min;
    n.renderZIndex();
  }
  c.requestSave();
}

/** Top-left position for a new item of the given size near the viewport center, avoiding exact overlaps. */
export function freeSpot(c: Canvas, width: number, height: number): Point {
  let x = Math.round(c.x - width / 2);
  let y = Math.round(c.y - height / 2);
  const taken = (px: number, py: number) => [...c.nodes.values()].some((n) => Math.abs(n.x - px) < 8 && Math.abs(n.y - py) < 8);
  for (let i = 0; i < 20 && taken(x, y); i++) { x += 30; y += 30; }
  return { x, y };
}

/** Steps `origin` by `step` until a non-overlapping spot of `size` is found among non-group nodes. */
export function openSpotFrom(c: Canvas, origin: Point, size: { width: number; height: number }, step: Point, maxSteps = 16): Point {
  let pos = { x: origin.x, y: origin.y };
  const others = [...c.nodes.values()].filter((o) => !isGroup(o)).map((o) => o.getBBox());
  for (let i = 0; i < maxSteps && others.some((o) => intersects(o, toBBox({ ...pos, ...size }))); i++) {
    pos = { x: pos.x + step.x, y: pos.y + step.y };
  }
  return pos;
}

/** Non-overlapping spot adjacent to `from` along `side`. */
export function adjacentSpot(c: Canvas, from: BBox, side: Side, size: { width: number; height: number }, gap = 100): Point {
  const n = sideNormal(side);
  const cx = center(from);
  const origin: Point = {
    x: n.x > 0 ? from.maxX + gap : n.x < 0 ? from.minX - gap - size.width : cx.x - size.width / 2,
    y: n.y > 0 ? from.maxY + gap : n.y < 0 ? from.minY - gap - size.height : cx.y - size.height / 2,
  };
  const step = n.x !== 0 ? { x: 0, y: size.height + 40 } : { x: size.width + 40, y: 0 };
  return openSpotFrom(c, origin, size, step, 12);
}

/** Ensures `folderPath` exists in the vault and returns its normalized path. */
export async function ensureVaultFolder(app: App, folderPath: string): Promise<string> {
  const dir = normalizePath(folderPath);
  if (dir && dir !== "/" && !app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
  return dir;
}

/** Finds an unused `${baseNoExt}.${ext}` (or `${baseNoExt} 1.${ext}`, ...) path in the vault. */
export async function uniqueVaultPath(app: App, baseNoExt: string, ext: string): Promise<string> {
  const cleanBase = normalizePath(baseNoExt);
  const exists = async (p: string): Promise<boolean> =>
    Boolean(app.vault.getAbstractFileByPath(p)) || Boolean(await app.vault.adapter?.exists?.(p));
  let candidate = normalizePath(`${cleanBase}.${ext}`);
  for (let i = 1; await exists(candidate); i++) candidate = normalizePath(`${cleanBase} ${i}.${ext}`);
  return candidate;
}

/** Resolves the user's configured new-file parent folder for `sourcePath` and returns an unused file path. */
export async function uniqueNewFilePath(app: App, sourcePath: string, stem: string, ext: string): Promise<string> {
  const folder = app.fileManager.getNewFileParent(sourcePath, `${stem}.${ext}`);
  const prefix = folder.path && folder.path !== "/" ? `${folder.path}/${stem}` : stem;
  return uniqueVaultPath(app, prefix, ext);
}
