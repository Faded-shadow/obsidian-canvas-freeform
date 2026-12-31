export const ACTIVE_TRACKPAD_PRESETS = ["pg-linear-calm", "pg-linear-mac", "arch-damped", "pg-flight", "native"] as const;
export type ActiveTrackpadPreset = typeof ACTIVE_TRACKPAD_PRESETS[number];
export type TrackpadFeelPreset = ActiveTrackpadPreset | "steady" | "precision";

export function normalizeTrackpadFeelPreset(raw?: string): ActiveTrackpadPreset {
	if (raw === "steady") return "arch-damped";
	if (raw === "precision") return "pg-linear-calm";
	return ACTIVE_TRACKPAD_PRESETS.find((p) => p === raw) ?? "pg-linear-calm";
}

export const PAN_PRESETS = {
	"pg-linear-calm": 0.35,
	"pg-linear-mac": 0.55,
	"pg-flight": 0.4,
	"arch-damped": {
		baseGain: 0.52,
		kneeSpeed: 1300,
		softSpan: 2200,
		minGainRatio: 0.45,
		minScaleComp: 0.85,
		tailPeakSpeed: 420,
		tailDelayMs: 80,
		tailHalfLifeMs: 95,
		tailFloor: 0.12,
	},
	native: null,
} as const;

interface SpeedSample {
	t: number;
	dx: number;
	dy: number;
	mag: number;
}

export interface PanTransferState {
	lastTime?: number;
	preset?: TrackpadFeelPreset;
	samples: SpeedSample[];
	peakSpeed: number;
	prevWindowSpeed: number;
	tailStartTime?: number;
	lastDirX: number;
	lastDirY: number;
}

export function createInitialPanTransferState(): PanTransferState {
	return { samples: [], peakSpeed: 0, prevWindowSpeed: 0, lastDirX: 0, lastDirY: 0 };
}

export function resetPanTransferState(_state?: PanTransferState): PanTransferState {
	return createInitialPanTransferState();
}

export interface PanTransferInput {
	dxCss: number;
	dyCss: number;
	timestamp: number;
	scale: number;
	viewportWidth: number;
	viewportHeight: number;
	preset: TrackpadFeelPreset;
	userGain: number;
}

export interface PanTransferResult {
	panDx: number;
	panDy: number;
	nextState: PanTransferState;
}

/**
 * Smooth, non-blocking trackpad pan transfer:
 * - Uses a rolling >=32ms speed window so sub-ms Chromium/PTP batched timestamps never crush deltas.
 * - Never imposes a hard total-distance brick wall on active continuous dragging.
 * - Softly compresses high-velocity flick spikes and progressively damps collinear decaying OS momentum tails.
 */
export function applyTrackpadPanTransfer(state: PanTransferState, input: PanTransferInput): PanTransferResult {
	const { dxCss, dyCss, timestamp, scale, userGain } = input;
	const preset = normalizeTrackpadFeelPreset(input.preset);
	const mag = Math.hypot(dxCss, dyCss);
	const idle: PanTransferResult = { panDx: 0, panDy: 0, nextState: state };
	if (![dxCss, dyCss, timestamp, scale, userGain, mag].every(Number.isFinite) || mag === 0) return idle;

	if (preset !== "arch-damped") {
		const gain = PAN_PRESETS[preset] ?? Math.max(0.35, Math.min(1.8, userGain));
		return { panDx: -dxCss * gain, panDy: -dyCss * gain, nextState: createInitialPanTransferState() };
	}

	const cfg = PAN_PRESETS[preset];
	const t = Math.max(timestamp, state.lastTime ?? timestamp);
	const fresh = state.lastTime === undefined || t - state.lastTime > 120 || preset !== state.preset;
	const baseSamples = fresh ? [] : state.samples.filter((s) => t - s.t <= 56);
	const samples: SpeedSample[] = [...baseSamples, { t, dx: dxCss, dy: dyCss, mag }];

	// Compute exact fencepost-free rolling speed over (samples[0].t, t] with a 32ms minimum span
	// so 0.1ms batched timestamps cannot fake huge speed and 60/120/240Hz match closely.
	const spanSec = Math.max(0.032, (t - samples[0]!.t) / 1000);
	let winDx = 0;
	let winDy = 0;
	const startIdx = samples.length >= 2 && t - samples[0]!.t >= 16 ? 1 : 0;
	for (let i = startIdx; i < samples.length; i++) {
		winDx += samples[i]!.dx;
		winDy += samples[i]!.dy;
	}
	const winSpeed = Math.hypot(winDx, winDy) / spanSec;

	const dirX = dxCss / mag;
	const dirY = dyCss / mag;
	const prevDirDot = fresh ? 1 : dirX * state.lastDirX + dirY * state.lastDirY;

	let peakSpeed = fresh ? winSpeed : Math.max(state.peakSpeed, winSpeed);
	let tailStartTime = fresh ? undefined : state.tailStartTime;

	// Only attenuate strictly collinear, steadily decaying momentum tails after a real flick.
	// A turn or renewed push ends the tail. At regular cadences, also check the latest
	// sample so the rolling window can't mask the first packet of a renewed push.
	const turned = !fresh && prevDirDot < 0.9;
	const last = baseSamples[baseSamples.length - 1];
	const prior = baseSamples[baseSamples.length - 2];
	const packetFaster =
		Boolean(last && prior) &&
		t > last!.t + 1 &&
		last!.t > prior!.t + 1 &&
		mag / (t - last!.t) > last!.mag / (last!.t - prior!.t);
	const accelerated =
		!fresh &&
		(tailStartTime === undefined
			? winSpeed > state.prevWindowSpeed * 1.12
			: winSpeed >= state.prevWindowSpeed || packetFaster);
	if (turned || accelerated) {
		tailStartTime = undefined;
		peakSpeed = winSpeed;
	} else if (
		!fresh &&
		peakSpeed >= cfg.tailPeakSpeed &&
		samples.length >= 3 &&
		winSpeed < state.prevWindowSpeed * 0.96 &&
		winSpeed < peakSpeed * 0.85
	) {
		tailStartTime ??= t;
	}

	// Mild scale compensation (0.85..1.0) so macro browsing stays nimble without feeling overly sensitive.
	const scaleComp = Math.min(1, Math.max(cfg.minScaleComp, 0.8 + 0.2 * Math.sqrt(Math.max(1e-4, scale))));

	// Soft high-speed flick compression that ALWAYS keeps >= minGainRatio (never freezes).
	const excess = Math.max(0, winSpeed - cfg.kneeSpeed);
	const speedFactor = cfg.minGainRatio + (1 - cfg.minGainRatio) / (1 + excess / cfg.softSpan);

	// Progressive tail damping after tailDelayMs.
	let tailFactor = 1;
	if (tailStartTime !== undefined && t - tailStartTime > cfg.tailDelayMs) {
		const tailElapsed = t - tailStartTime - cfg.tailDelayMs;
		tailFactor = cfg.tailFloor + (1 - cfg.tailFloor) * 2 ** (-tailElapsed / cfg.tailHalfLifeMs);
	}

	const effGain = cfg.baseGain * scaleComp * speedFactor * tailFactor;
	return {
		panDx: -dxCss * effGain,
		panDy: -dyCss * effGain,
		nextState: {
			lastTime: t,
			preset,
			samples,
			peakSpeed,
			prevWindowSpeed: winSpeed,
			tailStartTime,
			lastDirX: dirX,
			lastDirY: dirY,
		},
	};
}