import type { DetectedInputDevice, WheelNavigationMode } from "./wheel-gestures";

export const DOUBLE_CLICK_MARQUEE_MS = 450;
export const DOUBLE_CLICK_MARQUEE_DIST = 28;
export const TOUCH_TAP_SLOP = 8;
export const MOUSE_TAP_SLOP = 4;
export const MICRO_DRAG_ROLLBACK_PX = 8;
export const MICRO_DRAG_ROLLBACK_MS = 180;

export interface DragSlopProfile {
	touch: number;
	mouse: number;
	trackpadEmpty: number;
	trackpadUnselected: number;
	trackpadSelected: number;
}

export const ATLAS_DRAG_SLOP_PROFILE: DragSlopProfile = {
	touch: TOUCH_TAP_SLOP,
	mouse: MOUSE_TAP_SLOP,
	trackpadEmpty: 4,
	trackpadUnselected: 5,
	trackpadSelected: 3,
};

export const CANVAS_FREEFORM_DRAG_SLOP_PROFILE: DragSlopProfile = {
	touch: TOUCH_TAP_SLOP,
	mouse: MOUSE_TAP_SLOP,
	trackpadEmpty: 6,
	trackpadUnselected: 9,
	trackpadSelected: 5,
};

export interface PinchViewportResult {
	offsetX: number;
	offsetY: number;
	scale: number;
}

/**
 * Resolves whether the current session should use Trackpad ergonomics:
 * - Explicit "trackpad" wheel mode -> always trackpad
 * - Explicit "mouse" wheel mode -> never trackpad
 * - "auto" -> follows live/remembered detectedDevice
 */
export function isTrackpadProfileActive(
	wheelMode: WheelNavigationMode,
	detectedDevice: DetectedInputDevice
): boolean {
	if (wheelMode === "trackpad") return true;
	if (wheelMode === "mouse") return false;
	return detectedDevice === "trackpad";
}

/**
 * On trackpads, two-finger tap triggers the context menu and two-finger swipe already pans;
 * disabling right-click-drag pan avoids swallowing context menus on slight finger roll.
 */
export function shouldAllowRightClickPan(rightClickPan: boolean, isTrackpad: boolean): boolean {
	return rightClickPan && !isTrackpad;
}

/** Graded breakaway drag slop parameterized by plugin ergonomic profile. */
export function resolveDragSlopWithProfile(
	params: {
		pointerType: string;
		isTrackpad: boolean;
		isEmpty: boolean;
		isSelectedOrHandle: boolean;
	},
	profile: DragSlopProfile
): number {
	if (params.pointerType !== "mouse") return profile.touch;
	if (!params.isTrackpad) return profile.mouse;
	if (params.isSelectedOrHandle) return profile.trackpadSelected;
	if (params.isEmpty) return profile.trackpadEmpty;
	return profile.trackpadUnselected;
}

/**
 * Detects an accidental micro-drag (fast click with slight finger roll on a trackpad)
 * so the dragged node snaps back cleanly and dispatches as a selection click instead.
 */
export function shouldRollbackMicroDrag(params: {
	isTrackpad: boolean;
	elapsedMs: number;
	totalScreenDistPx: number;
	wasAlreadySelected: boolean;
}): boolean {
	if (!params.isTrackpad || params.wasAlreadySelected) return false;
	return params.elapsedMs <= MICRO_DRAG_ROLLBACK_MS && params.totalScreenDistPx <= MICRO_DRAG_ROLLBACK_PX;
}

/** AABB intersection test used by marquee box-selection. */
export function doesBoxIntersectRect(
	box: { x: number; y: number; w: number; h: number },
	rect: { minX: number; minY: number; maxX: number; maxY: number }
): boolean {
	const halfW = box.w / 2;
	const halfH = box.h / 2;
	return (
		box.x + halfW >= rect.minX &&
		box.x - halfW <= rect.maxX &&
		box.y + halfH >= rect.minY &&
		box.y - halfH <= rect.maxY
	);
}

/** Pure two-finger pinch/pan viewport solver keeping `anchorWorld` fixed beneath the moving midpoint. */
export function computePinchViewport(
	anchorWorld: { x: number; y: number },
	startScale: number,
	startDist: number,
	curDist: number,
	curMidLocal: { x: number; y: number },
	viewportWidth: number,
	viewportHeight: number,
	minScale = 0.08,
	maxScale = 16
): PinchViewportResult {
	const ratio = startDist > 4 ? curDist / startDist : 1;
	const scale = Math.max(minScale, Math.min(maxScale, startScale * ratio));
	return {
		offsetX: curMidLocal.x - viewportWidth / 2 - anchorWorld.x * scale,
		offsetY: curMidLocal.y - viewportHeight / 2 - anchorWorld.y * scale,
		scale,
	};
}