export const ZOOM_BUCKET_CAPACITY = 0.035;

export interface ZoomBudgetState {
	tokens: number;
	lastTime?: number;
}

export interface ZoomBudgetInput {
	dyCss: number;
	timestamp: number;
	physicalCtrlHeld: boolean;
}

export interface ZoomBudgetResult {
	deltaU: number;
	zoomFactor: number;
	capped: boolean;
	nextState: ZoomBudgetState;
}

export function createInitialZoomBudgetState(): ZoomBudgetState {
	return { tokens: ZOOM_BUCKET_CAPACITY };
}

export function resetZoomBudgetState(_state?: ZoomBudgetState): ZoomBudgetState {
	return createInitialZoomBudgetState();
}

export function consumeContinuousZoomBudget(state: ZoomBudgetState, input: ZoomBudgetInput): ZoomBudgetResult {
	const { dyCss, timestamp, physicalCtrlHeld } = input;
	if (![dyCss, timestamp].every(Number.isFinite)) {
		return { deltaU: 0, zoomFactor: 1, capped: false, nextState: state };
	}
	const t = Math.max(timestamp, state.lastTime ?? timestamp);
	const dt = (t - (state.lastTime ?? t)) / 1000;
	const tokens =
		state.lastTime === undefined || dt > 0.12
			? ZOOM_BUCKET_CAPACITY
			: Math.min(ZOOM_BUCKET_CAPACITY, state.tokens + dt * (physicalCtrlHeld ? 1.4 : 2));
	const req = -dyCss * (physicalCtrlHeld ? 0.0025 : 0.01);
	const deltaU = req ? Math.sign(req) * Math.min(Math.abs(req), tokens) : 0;
	return {
		deltaU,
		zoomFactor: Math.exp(deltaU),
		capped: Math.abs(req) > tokens,
		nextState: { lastTime: t, tokens: Math.max(0, tokens - Math.abs(deltaU)) },
	};
}