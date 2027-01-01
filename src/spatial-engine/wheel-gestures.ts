import {
	applyTrackpadPanTransfer,
	createInitialPanTransferState,
	type PanTransferState,
	type TrackpadFeelPreset,
} from "./pan-transfer";
import {
	consumeContinuousZoomBudget,
	createInitialZoomBudgetState,
	type ZoomBudgetState,
} from "./zoom-budget";

export type WheelNavigationMode = "auto" | "trackpad" | "mouse";
export type DetectedInputDevice = "unknown" | "trackpad" | "mouse";

export const BURST_IDLE_MS = 120;
export const DEFAULT_TRACKPAD_PAN_GAIN = 1;

export function wheelTimestamp(stamp: number, arrival: number, previous: number): number {
	return Number.isFinite(stamp) && stamp > 0 && stamp <= arrival && stamp >= previous
		? stamp
		: Math.max(previous, arrival);
}

export interface WheelEventInput {
	deltaX: number;
	deltaY: number;
	deltaMode: number;
	ctrlKey: boolean;
	metaKey: boolean;
	shiftKey: boolean;
	timestamp: number;
	lineHeightPx?: number;
	pageWidthPx?: number;
	pageHeightPx?: number;
	physicalCtrlHeld?: boolean;
}

type Action = "pan" | "zoom";

interface Burst {
	action: Action;
	time: number;
	dense: number;
	continuous: boolean;
	notch: boolean;
	pair: boolean;
}

export interface WheelGestureState {
	transfer?: PanTransferState;
	zoomBudget?: ZoomBudgetState;
	lastGesture: Action | "none";
	lastTime: number;
	detectedDevice?: DetectedInputDevice;
	deviceScore?: number;
	burst?: Burst;
	lastPinchTime?: number;
	pan?: { dx: number; dy: number; speed: number; t: number };
	arrest?: {
		time: number;
		reverse?: { dx: number; dy: number };
		fast?: { dx: number; dy: number; distance: number };
	};
}

export interface WheelClassifyOptions {
	trackpadPanGain?: number;
	isPointerDragging?: boolean;
	feelPreset?: TrackpadFeelPreset;
	scale?: number;
	viewportWidth?: number;
	viewportHeight?: number;
}

export interface WheelDecision {
	action: Action | "ignore";
	nextGesture: WheelGestureState["lastGesture"];
	nextState: WheelGestureState;
	detectedDevice: DetectedInputDevice;
	panDx?: number;
	panDy?: number;
	zoomFactor?: number;
	capped?: boolean;
}

export function createInitialWheelState(detectedDevice: DetectedInputDevice = "unknown"): WheelGestureState {
	return { lastGesture: "none", lastTime: 0, detectedDevice };
}

export function applyPointerBrakeToWheelState(state: WheelGestureState, now: number): WheelGestureState {
	return { ...state, transfer: undefined, arrest: { time: now } };
}

export interface AimSample {
	clientX: number;
	clientY: number;
	t: number;
	pointerId: number;
}

export function sampleAimBrake(
	history: AimSample[],
	sample: AimSample,
	armed: boolean,
	threshold = 4
): { samples: AimSample[]; trigger: boolean } {
	const samePointer = history[history.length - 1]?.pointerId === sample.pointerId;
	const valid = [sample.t, sample.clientX, sample.clientY].every(Number.isFinite);
	const samples =
		armed && valid
			? [...(samePointer ? history.filter((p) => p.t <= sample.t && sample.t - p.t <= 40) : []), sample]
			: [];
	const first = samples[0];
	return {
		samples,
		trigger:
			first !== undefined &&
			samples.length >= 2 &&
			Math.hypot(sample.clientX - first.clientX, sample.clientY - first.clientY) > threshold,
	};
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function classifyWheelEvent(
	input: WheelEventInput,
	mode: WheelNavigationMode,
	state: WheelGestureState,
	options: WheelClassifyOptions = {}
): WheelDecision {
	const t = input.timestamp;
	const unit = input.deltaMode === 1 ? (input.lineHeightPx ?? 16) : 1;
	let dx = input.deltaX * (input.deltaMode === 2 ? (input.pageWidthPx ?? 600) : unit);
	let dy = input.deltaY * (input.deltaMode === 2 ? (input.pageHeightPx ?? 600) : unit);
	const mag = Math.hypot(dx, dy);
	const next: WheelGestureState = { ...state };
	const result = (action: WheelDecision["action"], extra: Partial<WheelDecision> = {}): WheelDecision => {
		if (action !== "ignore") next.lastGesture = action;
		return {
			action,
			nextGesture: next.lastGesture,
			nextState: next,
			detectedDevice: next.detectedDevice ?? "unknown",
			...extra,
		};
	};
	if (!Number.isFinite(mag) || !Number.isFinite(t)) return result("ignore");
	next.lastTime = t;
	if (options.isPointerDragging) {
		next.transfer = undefined;
		if (next.arrest) next.arrest = { ...next.arrest, time: t };
		return result("ignore");
	}
	if (mode !== "auto") next.detectedDevice = mode;
	let prev = state.burst;
	if (prev && t - prev.time > BURST_IDLE_MS) {
		if (mode === "auto") {
			next.deviceScore = clamp((state.deviceScore ?? 0) + (prev.continuous ? -1 : prev.pair ? 1 : 0), -3, 3);
			if (next.deviceScore >= 2) next.detectedDevice = "mouse";
			if (next.deviceScore <= -2) next.detectedDevice = "trackpad";
		}
		prev = undefined;
	}
	if (input.ctrlKey || input.metaKey) {
		const discrete = mode === "mouse" || (input.deltaMode !== 0 && next.detectedDevice === "mouse");
		next.transfer = undefined;
		next.burst = undefined;
		next.arrest = undefined;
		next.pan = undefined;
		next.lastPinchTime = discrete ? undefined : t;
		if (discrete) return result("zoom", { zoomFactor: 1.15 ** -Math.sign(dy), capped: false });
		const z = consumeContinuousZoomBudget(state.zoomBudget ?? createInitialZoomBudgetState(), {
			dyCss: dy,
			timestamp: t,
			physicalCtrlHeld: input.physicalCtrlHeld === true,
		});
		next.zoomBudget = z.nextState;
		return result("zoom", { zoomFactor: z.zoomFactor, capped: z.capped });
	}
	if (state.lastPinchTime !== undefined && t - state.lastPinchTime <= 24 && mag <= 2) return result("ignore");
	next.lastPinchTime = undefined;
	const notch = input.deltaMode !== 0 || (dy !== 0 && (dy % 100 === 0 || dy % 120 === 0));
	const gap = prev ? t - prev.time : Infinity;
	const dense = mag > 0 && mag < 60 ? 1 + (gap < 25 ? (prev?.dense ?? 0) : 0) : 0;
	const action: Action =
		mode === "mouse"
			? "zoom"
			: mode === "trackpad"
				? "pan"
				: prev?.action ?? (input.deltaMode !== 0 || next.detectedDevice === "mouse" ? "zoom" : "pan");
	next.burst = {
		action,
		time: t,
		dense,
		notch,
		continuous:
			Boolean(prev?.continuous) ||
			Math.abs(dx) > 0.01 ||
			!Number.isInteger(dy) ||
			!Number.isInteger(dx) ||
			dense >= 3,
		pair: Boolean(prev?.pair) || (Boolean(prev?.notch) && notch && gap >= 35 && gap <= 160),
	};
	if (action === "zoom" && !input.shiftKey) {
		next.transfer = undefined;
		next.pan = undefined;
		return result("zoom", { zoomFactor: Math.exp(-Math.sign(dy) * Math.log(1.15)) });
	}
	if (action === "zoom") {
		dx = dx || dy;
		dy = 0;
	}
	const speed = mag / (gap > BURST_IDLE_MS ? 16 : Math.max(1, gap));
	const brake = state.arrest;
	const pan = state.pan;
	if (brake && pan && t - brake.time < 90 && t - state.lastTime < 90) {
		const reverse = dx * pan.dx + dy * pan.dy < 0 ? { dx, dy } : undefined;
		const fast =
			speed > 1.8 * pan.speed
				? {
						dx: (brake.fast?.dx ?? 0) + dx,
						dy: (brake.fast?.dy ?? 0) + dy,
						distance: (brake.fast?.distance ?? 0) + mag,
					}
				: undefined;
		if (reverse && brake.reverse) {
			dx += brake.reverse.dx;
			dy += brake.reverse.dy;
		} else if (fast && fast.distance >= 6) {
			dx = fast.dx;
			dy = fast.dy;
		} else {
			next.arrest = { time: t, reverse, fast };
			return result("ignore");
		}
	}
	next.arrest = undefined;
	next.pan = input.deltaMode === 0 && action === "pan" ? { dx, dy, t, speed } : undefined;
	const gain = clamp(
		Number.isFinite(options.trackpadPanGain) ? options.trackpadPanGain! : DEFAULT_TRACKPAD_PAN_GAIN,
		0.35,
		1.8
	);
	if (next.pan) {
		const p = applyTrackpadPanTransfer(state.transfer ?? createInitialPanTransferState(), {
			dxCss: dx,
			dyCss: dy,
			timestamp: t,
			scale: options.scale ?? 1,
			viewportWidth: options.viewportWidth ?? input.pageWidthPx ?? 800,
			viewportHeight: options.viewportHeight ?? input.pageHeightPx ?? 600,
			preset: options.feelPreset ?? "pg-linear-calm",
			userGain: gain,
		});
		next.transfer = p.nextState;
		return result("pan", { panDx: p.panDx, panDy: p.panDy });
	}
	next.transfer = undefined;
	return result("pan", { panDx: -dx * gain, panDy: -dy * gain });
}

/** Signed CSS pixels per second (camera translation, not pointer velocity). */
export function computeEdgeAutoPanVelocity(x: number, y: number, width: number, height: number): { dx: number; dy: number } {
	const m = Math.min(48, width / 4, height / 4);
	const ramp = (d: number) => (m > 0 ? clamp(1 - d / m, 0, 1) ** 2 : 0);
	const rx = ramp(x) - ramp(width - x);
	const ry = ramp(y) - ramp(height - y);
	const k = 840 / Math.max(1, Math.hypot(rx, ry));
	return { dx: rx * k, dy: ry * k };
}