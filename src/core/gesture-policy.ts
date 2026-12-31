import {
  CANVAS_FREEFORM_DRAG_SLOP_PROFILE,
  isTrackpadProfileActive,
  resolveDragSlopWithProfile,
  type DetectedInputDevice,
  type WheelNavigationMode,
} from "@spatial-atlas/engine";

export type ToolMode = "hand" | "select";
type TargetKind = "background" | "node" | "edge";

export function resolveEffectiveToolMode(params: {
  configuredToolMode: ToolMode;
  manualOverride: ToolMode | null;
  wheelMode: WheelNavigationMode;
  detectedDevice: DetectedInputDevice;
  trackpadAutoSelect: boolean;
}): ToolMode {
  if (params.manualOverride) return params.manualOverride;
  if (params.trackpadAutoSelect && isTrackpadProfileActive(params.wheelMode, params.detectedDevice)) return "select";
  return params.configuredToolMode;
}

export function resolveDragSlop(params: {
  pointerType: string;
  isTrackpad: boolean;
  targetKind: TargetKind;
  isAlreadySelected?: boolean;
}): number {
  const isEmpty = params.targetKind === "background";
  return resolveDragSlopWithProfile({ ...params, isEmpty, isSelectedOrHandle: !isEmpty && !!params.isAlreadySelected }, CANVAS_FREEFORM_DRAG_SLOP_PROFILE);
}

export interface InterceptContext {
  pointerType: string;
  button: number;
  tool: ToolMode;
  layoutLocked?: boolean;
  mouseGestures: boolean;
  middleClickPan?: boolean;
  rightClickPan?: boolean;
  spacePan: boolean;
  isInteractiveEl: boolean;
  isNativeHandle: boolean;
  isEditingNode: boolean;
  targetKind: TargetKind;
  targetLocked: boolean;
}

export interface DragContext {
  pointerType: string;
  button?: number;
  tool: ToolMode;
  layoutLocked?: boolean;
  mouseGestures: boolean;
  spacePan: boolean;
  longPressed: boolean;
  doubleClickEmpty?: boolean;
  targetKind: TargetKind;
  targetLocked: boolean;
  readonly: boolean;
  shiftKey?: boolean;
  shiftOrMod: boolean;
}

type DragDecision =
  | { action: "pan" }
  | { action: "drag"; additiveSelect: boolean }
  | { action: "marquee"; additive: boolean };

interface TapContext {
  pointerType: string;
  tool: ToolMode;
  spacePan: boolean;
  targetKind: TargetKind;
  isDouble: boolean;
  shiftOrMod: boolean;
}

type TapDecision =
  | "ignore-pan"
  | "bg-tap"
  | "bg-double-tap"
  | "activate"
  | "toggle-select"
  | "select-only-or-edit"
  | "select-only";

/**
 * Decides whether Canvas Freeform should intercept a pointerdown event instead of letting
 * Obsidian's native canvas handler process it.
 *
 * Unified desktop & mobile contract (aligned with Spatial Atlas):
 * - Middle button drag always pans when middleClickPan is enabled.
 * - Space+drag always pans anywhere (including over cards).
 * - In Hand mode (default), empty-space left-drag pans (Shift+drag or double-click+drag box-selects),
 *   while unlocked cards keep native desktop click/drag/scroll/edit unless mouseGestures is enabled.
 * - In Select mode, empty-space left-drag box-selects.
 * - Touch input always uses Freeform gestures (single-finger drag card / pan empty, two-finger pinch/pan).
 */
export function shouldInterceptPointer(ctx: InterceptContext): boolean {
  if (ctx.isInteractiveEl || ctx.isEditingNode) return false;
  if (ctx.pointerType !== "mouse") return !ctx.isNativeHandle;
  if (ctx.button === 1) return ctx.middleClickPan ?? true;
  if (ctx.button === 2) return ctx.rightClickPan ?? true;
  if (ctx.button !== 0) return false;
  if (ctx.spacePan) return true;
  if (ctx.layoutLocked && ctx.targetKind === "node") return true;
  if (ctx.isNativeHandle) return false;
  if (ctx.mouseGestures) return true;
  if (ctx.targetKind === "background") return true;
  if (ctx.targetKind === "node" && ctx.targetLocked) return true;
  return false;
}

/** Decides what a drag gesture does once movement exceeds tap slop. */
export function resolveDragAction(ctx: DragContext): DragDecision {
  if (ctx.spacePan || ctx.button === 1 || ctx.button === 2) return { action: "pan" };
  if (ctx.longPressed && ctx.targetKind === "background") return { action: "marquee", additive: true };
  if (ctx.targetKind === "node" && !ctx.targetLocked && !ctx.layoutLocked && !ctx.readonly) {
    return { action: "drag", additiveSelect: ctx.tool === "select" || ctx.longPressed || ctx.shiftOrMod };
  }
  if (ctx.tool === "select" && !ctx.layoutLocked) {
    return { action: "marquee", additive: ctx.pointerType !== "mouse" || ctx.shiftOrMod };
  }
  // Plan A1 direct mode on empty space: Shift+drag or double-click+drag box-selects (matching Spatial Atlas)
  if (ctx.pointerType === "mouse" && ctx.targetKind === "background" && !ctx.layoutLocked) {
    if (ctx.shiftKey || ctx.doubleClickEmpty) {
      return { action: "marquee", additive: ctx.doubleClickEmpty ? ctx.shiftOrMod : false };
    }
  }
  return { action: "pan" };
}

/** Decides what a tap/click (release without drag or long press) does. */
export function resolveTapAction(ctx: TapContext): TapDecision {
  if (ctx.pointerType === "mouse" && ctx.spacePan) {
    return ctx.targetKind === "background" ? "bg-tap" : "ignore-pan";
  }
  if (ctx.targetKind === "background") return ctx.isDouble ? "bg-double-tap" : "bg-tap";
  if (ctx.targetKind === "node") {
    if (ctx.isDouble) return "activate";
    if (ctx.pointerType === "mouse") return ctx.shiftOrMod ? "toggle-select" : "select-only-or-edit";
    return ctx.tool === "select" ? "toggle-select" : "select-only-or-edit";
  }
  if (ctx.pointerType === "mouse") return ctx.shiftOrMod ? "toggle-select" : "select-only";
  return ctx.tool === "select" ? "toggle-select" : "select-only";
}
