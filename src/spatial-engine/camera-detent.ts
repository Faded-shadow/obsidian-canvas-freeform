export interface ZoomDetentState {
	detentBudget: number;
	inDetent: boolean;
	lastTime: number;
}

export interface ZoomDetentResult {
	scale: number;
	snappedTo100: boolean;
	justSnapped: boolean;
	nextState: ZoomDetentState;
}

export interface DualTierGridSpec {
	fineStep: number;
	coarseStep: number;
	fineAlpha: number;
	coarseAlpha: number;
}

export const ZOOM_DETENT_TARGET = 1.0;
export const ZOOM_DETENT_BAND_EXP = 0.036;
export const ZOOM_DETENT_RESET_MS = 260;

export function createZoomDetentState(): ZoomDetentState {
	return { detentBudget: 0, inDetent: false, lastTime: 0 };
}

/** Apple Freeform 100% magnetic zoom detent for continuous pinch-zoom. */
export function applyZoomDetent(
	currentScale: number,
	factor: number,
	now: number,
	state: ZoomDetentState,
	targetScale = ZOOM_DETENT_TARGET
): ZoomDetentResult {
	if (!Number.isFinite(currentScale) || currentScale <= 0) currentScale = ZOOM_DETENT_TARGET;
	if (!Number.isFinite(factor) || factor <= 0 || !Number.isFinite(currentScale * factor) || currentScale * factor === 0) {
		return { scale: currentScale, snappedTo100: false, justSnapped: false, nextState: createZoomDetentState() };
	}
	if (!Number.isFinite(now)) now = 0;
	const expired = now - state.lastTime > ZOOM_DETENT_RESET_MS;
	const inDetent = expired ? false : state.inDetent;
	const budget = expired ? 0 : state.detentBudget;
	const expDelta = Math.log(Math.max(1e-4, factor));
	const rawNext = currentScale * factor;

	if (inDetent) {
		const nextBudget = budget + expDelta;
		if (Math.abs(nextBudget) < ZOOM_DETENT_BAND_EXP) {
			return {
				scale: targetScale,
				snappedTo100: true,
				justSnapped: false,
				nextState: { detentBudget: nextBudget, inDetent: true, lastTime: now },
			};
		}
		const excess = nextBudget - Math.sign(nextBudget) * ZOOM_DETENT_BAND_EXP;
		return {
			scale: targetScale * Math.exp(excess),
			snappedTo100: false,
			justSnapped: false,
			nextState: { detentBudget: 0, inDetent: false, lastTime: now },
		};
	}

	const diffPrev = currentScale - targetScale;
	const diffNext = rawNext - targetScale;
	if (Math.abs(diffPrev) > 0.002 && diffPrev * diffNext <= 0) {
		const overshoot = Math.log(rawNext / targetScale);
		if (Math.abs(overshoot) < ZOOM_DETENT_BAND_EXP) {
			return {
				scale: targetScale,
				snappedTo100: true,
				justSnapped: true,
				nextState: { detentBudget: overshoot, inDetent: true, lastTime: now },
			};
		}
	}
	return {
		scale: rawNext,
		snappedTo100: false,
		justSnapped: false,
		nextState: { detentBudget: 0, inDetent: false, lastTime: now },
	};
}

/** Shift-drag orthogonal axis lock (Apple Freeform / Keynote). */
export function applyShiftAxisLock(
	totalDx: number,
	totalDy: number,
	shiftHeld: boolean,
	lockThreshold = 6
): { dx: number; dy: number; lockedAxis: "x" | "y" | null } {
	if (!shiftHeld || Math.hypot(totalDx, totalDy) < lockThreshold) {
		return { dx: totalDx, dy: totalDy, lockedAxis: null };
	}
	return Math.abs(totalDx) >= Math.abs(totalDy)
		? { dx: totalDx, dy: 0, lockedAxis: "x" }
		: { dx: 0, dy: totalDy, lockedAxis: "y" };
}

/** Detects crossing 100% scale with hysteresis re-arming outside [0.97, 1.03]. */
export function detectScaleCrossing100(
	prev: number,
	next: number,
	armed: boolean
): { crossed: boolean; armed: boolean } {
	const crossed = armed && prev !== 1 && (prev - 1) * (next - 1) <= 0;
	return { crossed, armed: next < 0.97 || next > 1.03 || (armed && !crossed) };
}

/**
 * Asymptotic rubber-band soft clamp for continuous pinch-zoom beyond [minScale, maxScale]:
 * yields gently up to ±18% log-overshoot instead of hitting a hard wall.
 */
export function applyScaleRubberBand(
	desiredScale: number,
	minScale = 0.08,
	maxScale = 16,
	maxOvershootExp = 0.16
): { scale: number; stretched: boolean } {
	if (desiredScale >= minScale && desiredScale <= maxScale) {
		return { scale: desiredScale, stretched: false };
	}
	const bound = desiredScale < minScale ? minScale : maxScale;
	const overExp = Math.log(Math.max(1e-5, desiredScale) / bound);
	const dampedExp = Math.sign(overExp) * maxOvershootExp * (1 - Math.exp(-Math.abs(overExp) / 0.28));
	return { scale: bound * Math.exp(dampedExp), stretched: true };
}

/**
 * Continuous two-octave dot/grid cross-fade (Apple Freeform optical flow anchor):
 * keeps fineStep * scale in [minScreenStep, 2 * minScreenStep) while smoothly fading
 * fine dots in/out against coarse dots at 2 * fineStep so zooming never pops.
 */
export function computeDualTierGrid(scale: number, baseStep = 28, minScreenStep = 18): DualTierGridSpec {
	const safeScale = Math.max(1e-4, scale);
	let fineStep = baseStep;
	while (fineStep * safeScale < minScreenStep) fineStep *= 2;
	while (fineStep * safeScale >= minScreenStep * 2 && fineStep > 1) fineStep /= 2;
	const t = Math.max(0, Math.min(1, Math.log2((fineStep * safeScale) / minScreenStep)));
	const smooth = t * t * (3 - 2 * t);
	return {
		fineStep,
		coarseStep: fineStep * 2,
		fineAlpha: smooth,
		coarseAlpha: 1,
	};
}