import type { DirectedEdgeRef, Point } from "./geometry";

export interface LayoutRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  label?: string;
}

const naturalCmp = (a: LayoutRect, b: LayoutRect): number => {
  const la = a.label ?? a.id;
  const lb = b.label ?? b.id;
  const byLabel = la.localeCompare(lb, undefined, { numeric: true, sensitivity: "base" });
  return byLabel !== 0 ? byLabel : a.y - b.y || a.x - b.x;
};

/**
 * Arranges selected Canvas cards into a non-overlapping left-to-right directed tree/forest
 * while preserving the overall selection centroid.
 */
export function arrangeCanvasRectsTree(
  rects: ReadonlyArray<LayoutRect>,
  edges: ReadonlyArray<DirectedEdgeRef>,
  options: { gapX?: number; gapY?: number; rootId?: string } = {},
): Map<string, Point> {
  const out = new Map<string, Point>();
  if (rects.length === 0) return out;
  if (rects.length === 1) {
    out.set(rects[0].id, { x: rects[0].x, y: rects[0].y });
    return out;
  }

  const gapX = options.gapX ?? 90;
  const gapY = options.gapY ?? 32;
  const byId = new Map(rects.map((r) => [r.id, r]));
  const origCx = rects.reduce((s, r) => s + r.x + r.width / 2, 0) / rects.length;
  const origCy = rects.reduce((s, r) => s + r.y + r.height / 2, 0) / rects.length;

  const children = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (const r of rects) {
    children.set(r.id, []);
    indegree.set(r.id, 0);
  }
  for (const e of edges) {
    if (e.from === e.to || !byId.has(e.from) || !byId.has(e.to)) continue;
    const list = children.get(e.from)!;
    if (!list.includes(e.to)) {
      list.push(e.to);
      indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
    }
  }

  const ordered = [...rects].sort((a, b) => a.x - b.x || a.y - b.y || naturalCmp(a, b));
  const roots: string[] = [];
  if (options.rootId && byId.has(options.rootId)) roots.push(options.rootId);
  for (const r of ordered) {
    if ((indegree.get(r.id) ?? 0) === 0 && !roots.includes(r.id)) roots.push(r.id);
  }
  if (roots.length === 0) roots.push(ordered[0].id);

  // Build cycle-free spanning forest via BFS/DFS
  const visited = new Set<string>();
  const treeChildren = new Map<string, string[]>();
  const forestRoots: string[] = [];
  const buildTree = (startId: string) => {
    if (visited.has(startId)) return;
    forestRoots.push(startId);
    const stack = [startId];
    visited.add(startId);
    while (stack.length > 0) {
      const cur = stack.pop()!;
      const rawKids = (children.get(cur) ?? []).slice().sort((a, b) => {
        const ra = byId.get(a)!;
        const rb = byId.get(b)!;
        return ra.y - rb.y || naturalCmp(ra, rb);
      });
      const accepted: string[] = [];
      for (const k of rawKids) {
        if (!visited.has(k)) {
          visited.add(k);
          accepted.push(k);
          stack.push(k);
        }
      }
      treeChildren.set(cur, accepted);
    }
  };

  for (const r of roots) buildTree(r);
  for (const r of ordered) buildTree(r.id);

  const subtreeH = new Map<string, number>();
  const measure = (id: string): number => {
    const r = byId.get(id)!;
    const kids = treeChildren.get(id) ?? [];
    if (kids.length === 0) {
      subtreeH.set(id, r.height);
      return r.height;
    }
    let sum = 0;
    for (const k of kids) sum += measure(k);
    sum += gapY * (kids.length - 1);
    const h = Math.max(r.height, sum);
    subtreeH.set(id, h);
    return h;
  };
  for (const root of forestRoots) measure(root);

  const rawPos = new Map<string, Point>();
  const place = (id: string, x: number, topY: number) => {
    const r = byId.get(id)!;
    const blockH = subtreeH.get(id) ?? r.height;
    rawPos.set(id, { x, y: topY + (blockH - r.height) / 2 });
    const kids = treeChildren.get(id) ?? [];
    if (kids.length === 0) return;
    const kidsTotal = kids.reduce((s, k) => s + (subtreeH.get(k) ?? byId.get(k)!.height), 0) + gapY * (kids.length - 1);
    let cy = topY + (blockH - kidsTotal) / 2;
    const nextX = x + r.width + gapX;
    for (const k of kids) {
      const kh = subtreeH.get(k) ?? byId.get(k)!.height;
      place(k, nextX, cy);
      cy += kh + gapY;
    }
  };

  let cursorY = 0;
  for (const root of forestRoots) {
    const h = subtreeH.get(root) ?? byId.get(root)!.height;
    place(root, 0, cursorY);
    cursorY += h + gapY * 1.6;
  }

  const newCx = rects.reduce((s, r) => s + rawPos.get(r.id)!.x + r.width / 2, 0) / rects.length;
  const newCy = rects.reduce((s, r) => s + rawPos.get(r.id)!.y + r.height / 2, 0) / rects.length;
  const dx = origCx - newCx;
  const dy = origCy - newCy;
  for (const r of rects) {
    const p = rawPos.get(r.id)!;
    out.set(r.id, { x: Math.round(p.x + dx), y: Math.round(p.y + dy) });
  }
  return out;
}

/**
 * Arranges selected Canvas cards into ordered vertical rails (columns)
 * while preserving overall selection centroid.
 */
export function arrangeCanvasRectsColumn(
  rects: ReadonlyArray<LayoutRect>,
  options: { gapX?: number; gapY?: number; maxPerColumn?: number } = {},
): Map<string, Point> {
  const out = new Map<string, Point>();
  if (rects.length === 0) return out;
  if (rects.length === 1) {
    out.set(rects[0].id, { x: rects[0].x, y: rects[0].y });
    return out;
  }

  const gapX = options.gapX ?? 56;
  const gapY = options.gapY ?? 28;
  const maxPerCol = Math.max(1, options.maxPerColumn ?? Math.max(4, Math.ceil(Math.sqrt(rects.length * 1.4))));
  const origCx = rects.reduce((s, r) => s + r.x + r.width / 2, 0) / rects.length;
  const origCy = rects.reduce((s, r) => s + r.y + r.height / 2, 0) / rects.length;

  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x || naturalCmp(a, b));
  const rawPos = new Map<string, Point>();
  let colX = 0;
  for (let i = 0; i < sorted.length; i += maxPerCol) {
    const slice = sorted.slice(i, i + maxPerCol);
    const colW = Math.max(...slice.map((r) => r.width));
    let curY = 0;
    for (const r of slice) {
      rawPos.set(r.id, { x: colX, y: curY });
      curY += r.height + gapY;
    }
    colX += colW + gapX;
  }

  const newCx = rects.reduce((s, r) => s + rawPos.get(r.id)!.x + r.width / 2, 0) / rects.length;
  const newCy = rects.reduce((s, r) => s + rawPos.get(r.id)!.y + r.height / 2, 0) / rects.length;
  const dx = origCx - newCx;
  const dy = origCy - newCy;
  for (const r of rects) {
    const p = rawPos.get(r.id)!;
    out.set(r.id, { x: Math.round(p.x + dx), y: Math.round(p.y + dy) });
  }
  return out;
}
