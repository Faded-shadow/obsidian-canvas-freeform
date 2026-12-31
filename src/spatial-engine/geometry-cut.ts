export interface Point2D {
	x: number;
	y: number;
}

export type HandleSide = "top" | "right" | "bottom" | "left";

export interface CenterBox extends Point2D {
	w: number;
	h: number;
}

type P = Point2D;
type Path<T> = { edge: T; points: readonly P[] };

const distance = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);
const turn = (a: P, b: P, c: P) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
const inside = (a: P, b: P, c: P) =>
	c.x >= Math.min(a.x, b.x) &&
	c.x <= Math.max(a.x, b.x) &&
	c.y >= Math.min(a.y, b.y) &&
	c.y <= Math.max(a.y, b.y);

export function segmentsIntersect(a: P, b: P, c: P, d: P): boolean {
	const u = turn(a, b, c);
	const v = turn(a, b, d);
	const s = turn(c, d, a);
	const t = turn(c, d, b);
	return (
		(u * v < 0 && s * t < 0) ||
		(!u && inside(a, b, c)) ||
		(!v && inside(a, b, d)) ||
		(!s && inside(c, d, a)) ||
		(!t && inside(c, d, b))
	);
}

export function polylineIntersectsPolyline(a: readonly P[], b: readonly P[]): boolean {
	for (let i = 1; i < a.length; i++) {
		for (let j = 1; j < b.length; j++) {
			if (segmentsIntersect(a[i - 1]!, a[i]!, b[j - 1]!, b[j]!)) return true;
		}
	}
	return false;
}

export function pointToSegmentDistance(pt: P, a: P, b: P): number {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const len2 = dx * dx + dy * dy;
	const t = len2 ? Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2)) : 0;
	return Math.hypot(pt.x - a.x - t * dx, pt.y - a.y - t * dy);
}

export function pointToPolylineDistance(pt: P, points: readonly P[]): number {
	let best = points.length === 1 ? distance(pt, points[0]!) : Infinity;
	for (let i = 1; i < points.length; i++) {
		best = Math.min(best, pointToSegmentDistance(pt, points[i - 1]!, points[i]!));
	}
	return best;
}

function sample(steps: number, fn: (t: number, u: number) => P): P[] {
	const n = Number.isFinite(steps) ? Math.max(1, Math.floor(steps)) : 16;
	return Array.from({ length: n + 1 }, (_, i) => fn(i / n, 1 - i / n));
}

export function sampleQuadraticBezier(a: P, b: P, c: P, steps = 16): P[] {
	return sample(steps, (t, u) => ({
		x: u * u * a.x + 2 * t * u * b.x + t * t * c.x,
		y: u * u * a.y + 2 * t * u * b.y + t * t * c.y,
	}));
}

export function sampleCubicBezier(a: P, b: P, c: P, d: P, steps = 16): P[] {
	return sample(steps, (t, u) => ({
		x: u ** 3 * a.x + 3 * t * u * u * b.x + 3 * u * t * t * c.x + t ** 3 * d.x,
		y: u ** 3 * a.y + 3 * t * u * u * b.y + 3 * u * t * t * c.y + t ** 3 * d.y,
	}));
}

const directions = {
	top: [0, -1],
	right: [1, 0],
	bottom: [0, 1],
	left: [-1, 0],
} as const;

function offset(p: P, side: HandleSide, amount: number): P {
	const [dx, dy] = directions[side];
	return { x: p.x + dx * amount, y: p.y + dy * amount };
}

export function sampleEdgeCurve(
	from: P,
	to: P,
	style: "bezier" | "straight" | "orthogonal" | "curve" | "elbow",
	fromSide?: HandleSide,
	toSide?: HandleSide
): P[] {
	if (style === "straight") return [from, to];
	if (style === "orthogonal" || style === "elbow") {
		const x = (from.x + to.x) / 2;
		const y = (from.y + to.y) / 2;
		return fromSide === "top" || fromSide === "bottom"
			? [from, { x: from.x, y }, { x: to.x, y }, to]
			: [from, { x, y: from.y }, { x, y: to.y }, to];
	}
	const length = distance(from, to) / 3;
	const rightward = to.x >= from.x;
	return sampleCubicBezier(
		from,
		offset(from, fromSide ?? (rightward ? "right" : "left"), length),
		offset(to, toSide ?? (rightward ? "left" : "right"), length),
		to
	);
}

export function findCutEdges<T extends { id: string }>(cutTrail: readonly P[], edges: readonly Path<T>[]): T[] {
	const hits = new Map<string, T>();
	for (const { edge, points } of edges) {
		if (!hits.has(edge.id) && polylineIntersectsPolyline(cutTrail, points)) {
			hits.set(edge.id, edge);
		}
	}
	return [...hits.values()];
}

export function findCutEdgeIds(
	trail: readonly P[],
	edges: ReadonlyArray<{ id: string; points: readonly P[] }>
): string[] {
	const hits = new Set<string>();
	for (const e of edges) {
		if (!hits.has(e.id) && polylineIntersectsPolyline(trail, e.points)) {
			hits.add(e.id);
		}
	}
	return [...hits];
}

export function findNearestEdge<T extends { id: string }>(
	pt: P,
	edges: readonly Path<T>[],
	maxDist: number
): { edge: T; dist: number; mid: P } | null {
	let best: { edge: T; dist: number; mid: P } | null = null;
	for (const { edge, points } of edges) {
		const dist = pointToPolylineDistance(pt, points);
		if (points.length && dist <= maxDist && (!best || dist < best.dist)) {
			best = { edge, dist, mid: points[Math.floor(points.length / 2)]! };
		}
	}
	return best;
}

export function computeFourDirHandles(box: CenterBox, gap: number): Array<{ side: HandleSide; x: number; y: number }> {
	return (["top", "right", "bottom", "left"] as const).map((side) => ({
		side,
		...offset(box, side, gap + (side === "top" || side === "bottom" ? box.h : box.w) / 2),
	}));
}

export function hitTestFourDirHandles(
	box: CenterBox,
	wx: number,
	wy: number,
	gap: number,
	hitRadius: number
): HandleSide | null {
	return computeFourDirHandles(box, gap).find((p) => distance(p, { x: wx, y: wy }) <= hitRadius)?.side ?? null;
}

export function detectGraftDropTarget<T extends P & { id: string }>(
	dragPos: P,
	candidates: ReadonlyArray<{ item: T; w: number; h: number }>,
	excludeIds: ReadonlySet<string>,
	options?: { zoneWidth?: number; padY?: number }
): T | null {
	let best: T | null = null;
	let min = Infinity;
	for (const { item, w, h } of candidates) {
		const right = item.x + w / 2;
		if (
			excludeIds.has(item.id) ||
			dragPos.x < right - 10 ||
			dragPos.x > right + (options?.zoneWidth ?? 86) ||
			Math.abs(dragPos.y - item.y) > h / 2 + (options?.padY ?? 26)
		) {
			continue;
		}
		const dist = distance(dragPos, { x: right + 24, y: item.y });
		if (dist < min) {
			min = dist;
			best = item;
		}
	}
	return best;
}