import { BBox, Guide, snapToObjects } from "./geometry";

export interface StickyBoxSnapState {
  lockedDx: number | null;
  lockedDy: number | null;
  guidesX: Guide[];
  guidesY: Guide[];
}

export function createStickyBoxSnapState(): StickyBoxSnapState {
  return { lockedDx: null, lockedDy: null, guidesX: [], guidesY: [] };
}

/** Stateful magnetic snap guide solver for Canvas Freeform boxes with breakaway resistance. */
export function stepStickyBoxSnap(params: {
  state: StickyBoxSnapState;
  startBox: BBox;
  rawDx: number;
  rawDy: number;
  others: readonly BBox[];
  enterTol: number;
  breakawayTol: number;
}): { dx: number; dy: number; guides: Guide[]; justSnapped: boolean } {
  const { state, startBox, rawDx, rawDy, others, enterTol, breakawayTol } = params;
  let justSnapped = false;

  if (state.lockedDx !== null && Math.abs(rawDx - state.lockedDx) > breakawayTol) {
    state.lockedDx = null;
    state.guidesX = [];
  }
  if (state.lockedDy !== null && Math.abs(rawDy - state.lockedDy) > breakawayTol) {
    state.lockedDy = null;
    state.guidesY = [];
  }

  const probeDx = state.lockedDx ?? rawDx;
  const probeDy = state.lockedDy ?? rawDy;
  const probeBox: BBox = {
    minX: startBox.minX + probeDx, minY: startBox.minY + probeDy,
    maxX: startBox.maxX + probeDx, maxY: startBox.maxY + probeDy,
  };
  const snap = snapToObjects(probeBox, [...others], enterTol);
  const gx = snap.guides.filter((g) => g.axis === "x");
  const gy = snap.guides.filter((g) => g.axis === "y");

  if (state.lockedDx === null && gx.length > 0) {
    state.lockedDx = probeDx + snap.dx;
    state.guidesX = gx;
    justSnapped = true;
  } else if (state.lockedDx !== null && gx.length > 0) {
    state.guidesX = gx;
  }

  if (state.lockedDy === null && gy.length > 0) {
    state.lockedDy = probeDy + snap.dy;
    state.guidesY = gy;
    justSnapped = true;
  } else if (state.lockedDy !== null && gy.length > 0) {
    state.guidesY = gy;
  }

  return {
    dx: state.lockedDx ?? rawDx,
    dy: state.lockedDy ?? rawDy,
    guides: [...state.guidesX, ...state.guidesY],
    justSnapped,
  };
}
