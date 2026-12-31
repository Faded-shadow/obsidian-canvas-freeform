import { describe, expect, it } from "vitest";
import {
  applyPointerBrakeToWheelState,
  applyShiftAxisLock,
  applyZoomDetent,
  classifyWheelEvent,
  createInitialWheelState,
  createZoomDetentState,
  shouldAllowRightClickPan,
  shouldRollbackMicroDrag,
  ZOOM_BUCKET_CAPACITY,
  type WheelClassifyOptions,
  type WheelEventInput,
  type WheelGestureState,
  type WheelNavigationMode,
} from "@spatial-atlas/engine";
import { buildEdgePath } from "../src/core/edge-path";
import { createStickyBoxSnapState, stepStickyBoxSnap } from "../src/core/box-snap";
import {
  resolveDragAction, resolveDragSlop, resolveEffectiveToolMode, resolveTapAction,
  shouldInterceptPointer, type DragContext, type InterceptContext,
} from "../src/core/gesture-policy";
import { renameScenePath } from "../src/core/state-model";
import { sceneZoom, stepIndex } from "../src/core/scenes";

const wheel = (
  event: Partial<WheelEventInput>,
  mode: WheelNavigationMode = "auto",
  state: WheelGestureState = createInitialWheelState(),
  options?: WheelClassifyOptions,
) => classifyWheelEvent({ deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, timestamp: 1000, ...event }, mode, state, options);

describe("wheel navigation", () => {
  it.each([
    ["pg-linear-calm", 0.35], ["pg-linear-mac", 0.55], ["arch-damped", 0.52],
    ["pg-flight", 0.4], ["native", 1.25],
  ] as const)("transfers both axes with the %s preset", (feelPreset, gain) => {
    const pan = wheel({ deltaX: -3, deltaY: 4 }, "trackpad", undefined, { feelPreset, trackpadPanGain: 1.25 });
    expect(pan.action).toBe("pan");
    expect(pan.panDx).toBeCloseTo(3 * gain);
    expect(pan.panDy).toBeCloseTo(-4 * gain);
  });

  it.each(["ctrlKey", "metaKey"] as const)("budgets continuous %s pinch and ignores post-pinch micro-drift", (key) => {
    const pinch = wheel({ [key]: true, deltaY: -12 }, "trackpad");
    expect(pinch).toMatchObject({ action: "zoom", capped: true });
    expect(pinch.zoomFactor).toBeCloseTo(Math.exp(ZOOM_BUCKET_CAPACITY), 10);
    const exhausted = wheel({ [key]: true, deltaY: -12 }, "trackpad", pinch.nextState);
    expect(exhausted.zoomFactor).toBe(1);
    const refill = wheel({ [key]: true, deltaY: -12, timestamp: 1005 }, "trackpad", exhausted.nextState);
    expect(refill.zoomFactor).toBeCloseTo(Math.exp(0.01), 10);
    const drift = wheel({ deltaY: 1, timestamp: 1029 }, "trackpad", refill.nextState);
    expect(drift.action).toBe("ignore");
    expect(wheel({ deltaY: 1, timestamp: 1030 }, "trackpad", drift.nextState).action).toBe("pan");
  });

  it("learns from completed continuous bursts and requires repeated notch pairs to switch to mouse", () => {
    let state = createInitialWheelState();
    const sample = (timestamp: number, deltaY: number) => {
      const decision = wheel({ timestamp, deltaY }, "auto", state);
      state = decision.nextState;
      return decision;
    };
    sample(1000, 3.5);
    expect(sample(1200, 2.5).detectedDevice).toBe("unknown");
    expect(sample(1400, 120)).toMatchObject({ action: "pan", detectedDevice: "trackpad" });
    // An isolated notch is not evidence of a mouse. Four distinct pairs then overcome the trackpad bias.
    for (const t of [1600, 1800, 2000, 2200]) {
      expect(sample(t, 120).detectedDevice).toBe("trackpad");
      expect(sample(t + 50, 120).action).toBe("pan");
    }
    expect(sample(2400, 120)).toMatchObject({ action: "zoom", detectedDevice: "mouse" });
  });

  it("brakes momentum but resumes on a confirmed reversal or a fast new push", () => {
    const swipe = wheel({ deltaY: 8 }, "trackpad");
    const brake = applyPointerBrakeToWheelState(swipe.nextState, 1002);
    const tail = wheel({ deltaY: 2, timestamp: 1016 }, "trackpad", brake);
    expect(tail.action).toBe("ignore");
    const reverse = wheel({ deltaY: -2, timestamp: 1032 }, "trackpad", tail.nextState);
    expect(reverse.action).toBe("ignore");
    expect(wheel({ deltaY: -2, timestamp: 1048 }, "trackpad", reverse.nextState).panDy).toBeCloseTo(4 * 0.35);
    expect(wheel({ deltaY: 24, timestamp: 1032 }, "trackpad", tail.nextState).panDy).toBeCloseTo(-24 * 0.35);
  });

  it.each([[0, -120, 120], [1, -2, 32], [2, -1, 720]])("converts Shift+mouse mode %i units to horizontal pan", (deltaMode, deltaY, panDx) => {
    const pan = wheel({ deltaMode, deltaY, pageHeightPx: 720, shiftKey: true }, "mouse");
    expect(pan).toMatchObject({ action: "pan", panDx, detectedDevice: "mouse" });
    expect(Math.abs(pan.panDy!)).toBe(0);
  });

  it("resolves adaptive trackpad tool mode, graded breakaway slop, right-click safety, and micro-drag rollback", () => {
    expect(resolveEffectiveToolMode({ configuredToolMode: "hand", manualOverride: null, wheelMode: "auto", detectedDevice: "trackpad", trackpadAutoSelect: true })).toBe("select");
    expect(resolveEffectiveToolMode({ configuredToolMode: "hand", manualOverride: "hand", wheelMode: "auto", detectedDevice: "trackpad", trackpadAutoSelect: true })).toBe("hand");
    expect(shouldAllowRightClickPan(true, true)).toBe(false);
    expect(resolveDragSlop({ pointerType: "mouse", isTrackpad: true, targetKind: "background" })).toBe(6);
    expect(resolveDragSlop({ pointerType: "mouse", isTrackpad: true, targetKind: "node", isAlreadySelected: false })).toBe(9);
    expect(resolveDragSlop({ pointerType: "mouse", isTrackpad: true, targetKind: "node", isAlreadySelected: true })).toBe(5);
    expect(shouldRollbackMicroDrag({ isTrackpad: true, elapsedMs: 100, totalScreenDistPx: 7, wasAlreadySelected: false })).toBe(true);
  });

  it("snaps 100% zoom detent, locks Shift drag axes, and holds sticky snap guides", () => {
    let dz = createZoomDetentState();
    const s100 = applyZoomDetent(0.985, 1.025, 100, dz);
    expect(s100.scale).toBe(1.0);
    expect(s100.justSnapped).toBe(true);
    dz = s100.nextState;
    expect(applyZoomDetent(1.0, 1.01, 116, dz).scale).toBe(1.0);
    expect(applyZoomDetent(1.0, 1.04, 132, dz).scale).toBeGreaterThan(1.0);

    expect(applyShiftAxisLock(30, 8, true)).toEqual({ dx: 30, dy: 0, lockedAxis: "x" });

    const snapState = createStickyBoxSnapState();
    const startBox = { minX: 0, minY: 0, maxX: 100, maxY: 60 };
    const others = [{ minX: 100, minY: 200, maxX: 200, maxY: 260 }];
    const e1 = stepStickyBoxSnap({ state: snapState, startBox, rawDx: 96, rawDy: 0, others, enterTol: 8, breakawayTol: 13 });
    expect(e1.dx).toBe(100);
    expect(e1.justSnapped).toBe(true);
    const e2 = stepStickyBoxSnap({ state: snapState, startBox, rawDx: 109, rawDy: 0, others, enterTol: 8, breakawayTol: 13 });
    expect(e2.dx).toBe(100);
    const e3 = stepStickyBoxSnap({ state: snapState, startBox, rawDx: 116, rawDy: 0, others, enterTol: 8, breakawayTol: 13 });
    expect(e3.dx).toBe(116);
  });
});

describe("gesture policy at native input boundaries", () => {
  const touch: InterceptContext = {
    pointerType: "touch", button: 0, tool: "hand", mouseGestures: false, spacePan: false,
    isInteractiveEl: false, isNativeHandle: false, isEditingNode: false, targetKind: "node", targetLocked: false,
  };
  it.each(["isInteractiveEl", "isNativeHandle", "isEditingNode"] as const)("yields touch input for %s", (flag) => {
    expect(shouldInterceptPointer(touch)).toBe(true);
    expect(shouldInterceptPointer({ ...touch, [flag]: true })).toBe(false);
  });

  it("pans instead of dragging read-only cards; a long press on the background adds a marquee", () => {
    const drag: DragContext = { ...touch, longPressed: false, readonly: true, shiftOrMod: false };
    expect(resolveDragAction(drag)).toEqual({ action: "pan" });
    expect(resolveDragAction({ ...drag, targetKind: "background", longPressed: true })).toEqual({ action: "marquee", additive: true });
  });

  it("toggles a tapped edge in touch select mode but replaces selection in hand mode", () => {
    const tap = { ...touch, targetKind: "edge" as const, isDouble: false, shiftOrMod: false };
    expect(resolveTapAction({ ...tap, tool: "select" })).toBe("toggle-select");
    expect(resolveTapAction(tap)).toBe("select-only");
  });

  it("supports Plan A1 right-click pan, layout lock, and double-click empty marquee", () => {
    const mouseBg: InterceptContext = {
      pointerType: "mouse", button: 2, tool: "hand", layoutLocked: false, mouseGestures: false,
      rightClickPan: true, spacePan: false, isInteractiveEl: false, isNativeHandle: false,
      isEditingNode: false, targetKind: "node", targetLocked: false,
    };
    expect(shouldInterceptPointer(mouseBg)).toBe(true);
    expect(shouldInterceptPointer({ ...mouseBg, rightClickPan: false })).toBe(false);
    expect(resolveDragAction({ ...mouseBg, longPressed: false, readonly: false, shiftOrMod: false })).toEqual({ action: "pan" });

    // Layout lock protects cards from accidental drag while preserving pan
    expect(shouldInterceptPointer({ ...mouseBg, button: 0, layoutLocked: true })).toBe(true);
    expect(resolveDragAction({
      ...mouseBg, button: 0, layoutLocked: true, longPressed: false, readonly: false, shiftOrMod: false,
    })).toEqual({ action: "pan" });

    // Double-click empty drag in direct mode triggers marquee
    expect(resolveDragAction({
      ...mouseBg, button: 0, targetKind: "background", doubleClickEmpty: true,
      longPressed: false, readonly: false, shiftOrMod: false,
    })).toEqual({ action: "marquee", additive: false });
  });
});

describe("saved scene navigation", () => {
  const scene = { id: "a", name: "Detail", x: 10, y: 20, zoom: 2, width: 400, height: 200 };

  it("re-keys only the renamed canvas without mutating the store", () => {
    const store = { "old.canvas": [scene], "other.canvas": [] };
    expect(renameScenePath(store, "missing.canvas", "new.canvas")).toBe(store);
    expect(renameScenePath(store, "old.canvas", "new.canvas")).toEqual({ "new.canvas": [scene], "other.canvas": [] });
    expect(store["old.canvas"]).toEqual([scene]);
  });

  it("starts backward navigation at the last scene and handles a singleton or empty list", () => {
    expect(stepIndex(3, -1, -1)).toBe(2);
    expect(stepIndex(1, 0, -1)).toBe(0);
    expect(stepIndex(0, -1, -1)).toBe(-1);
  });

  it("fits the saved area using the limiting dimension and falls back to the saved zoom", () => {
    expect(sceneZoom(scene, 200, 800)).toBe(-1);
    expect(sceneZoom(scene, 800, 50)).toBe(-2);
    expect(sceneZoom({ ...scene, height: undefined }, 800, 50)).toBe(scene.zoom);
    expect(sceneZoom(scene, 0, 50)).toBe(scene.zoom);
  });
});

describe("edge arrow geometry", () => {
  it("shortens a diagonal stroke at both arrow bases without moving the logical anchors", () => {
    const a = { x: 0, y: 0 }, b = { x: 30, y: 40 };
    const path = buildEdgePath("straight", a, "bottom", b, "top", true, true);
    expect(path.d).toBe("M6.24 8.32 L23.76 31.68");
    expect(path.points).toEqual([a, b]);
    expect(path.toAngle - path.fromAngle).toBeCloseTo(180);
  });

  it("keeps a coincident straight edge finite even with two arrowheads", () => {
    const anchor = { x: 7, y: 11 };
    const path = buildEdgePath("straight", anchor, "left", anchor, "top", true, true);
    expect(path.d).toBe("M7 11 L7 11");
    expect(Number.isFinite(path.fromAngle) && Number.isFinite(path.toAngle)).toBe(true);
  });
});
