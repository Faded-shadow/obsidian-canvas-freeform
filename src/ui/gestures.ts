import {
  DOUBLE_CLICK_MARQUEE_DIST, DOUBLE_CLICK_MARQUEE_MS, isTrackpadProfileActive, shouldAllowRightClickPan,
  type DetectedInputDevice, type TrackpadFeelPreset, type WheelNavigationMode,
} from "@spatial-atlas/engine";
import {
  applyCanvasPinch, beginCanvasPinch, type CanvasPinchState, edgeFromTarget, edgeNear, isLocked, nodeFromTarget, toCanvas,
} from "../canvas-api";
import { Canvas, CanvasEdge, CanvasNode, isGroup } from "../canvas-types";
import { Point, distance } from "../core/geometry";
import { resolveDragSlop, resolveTapAction, shouldInterceptPointer } from "../core/gesture-policy";
import { createGestureSession, PanSession, type GestureSession, type GestureSessionHost, type GestureTarget } from "./gesture-sessions";
import { targetElement } from "./dom";
import { INTERACTIVE_SEL, KeyboardShortcuts, type KeyboardHost } from "./keyboard-shortcuts";
import { WheelCoalescer } from "./wheel-coalescer";

const LONG_PRESS_MS = 450;
const DOUBLE_TAP_MS = 320;
const NATIVE_HANDLE_SEL = ".canvas-node-resizer, .canvas-node-connection-point";

export interface GestureHost extends Omit<GestureSessionHost, "isTrackpadActive">, KeyboardHost {
  doubleClickBoxSelect(): boolean;
  middleClickPan(): boolean;
  rightClickPan(): boolean;
  wheelMode(): WheelNavigationMode;
  trackpadPanGain?(): number;
  trackpadFeelPreset?(): TrackpadFeelPreset;
  onDetectedDeviceChange?(device: DetectedInputDevice): void;
  onZoomDetent100?(): void;
  setInteracting(on: boolean): void;
  setWheelNavigating?(on: boolean): void;
  onBackgroundTap(): void;
  onBackgroundDoubleTap(pos: Point): void;
  onNodeActivate(node: CanvasNode): void;
  onEdgeActivate?(edge: CanvasEdge): void;
}

interface ActivePointer {
  id: number; button: number; pointerType: string;
  spacePan: boolean; xCut: boolean; ctrlOrMeta: boolean; shiftKey: boolean; shiftOrMod: boolean;
  doubleClickEmpty: boolean; start: Point; downTime: number; wasSelected: boolean;
  target: GestureTarget; longPressed: boolean; timer: number; session: GestureSession | null;
}

/** Freeform-style touch pointer router, two-finger pinch coordinator, and wheel/keyboard bridge. */
export class Gestures {
  private readonly pointers = new Map<number, Point>();
  private single: ActivePointer | null = null;
  private pinch: CanvasPinchState | null = null;
  private lastTap: { t: number; p: Point; key: string } | null = null;
  private lastEmptyMouseClick: { t: number; p: Point } | null = null;
  private readonly wheel: WheelCoalescer;
  private readonly keyboard: KeyboardShortcuts;
  private readonly sessionHost: GestureSessionHost;
  private readonly win: Window;
  private suppressClicksUntil = 0;
  private suppressContextMenuUntil = 0;
  private swallowMouse = false;
  private swallowMouseUpUntil = 0;
  private lastPointerType = "touch";

  constructor(private readonly host: GestureHost) {
    const el = host.canvas.wrapperEl;
    this.win = el.win ?? window;
    this.wheel = new WheelCoalescer(host, this.win);
    this.keyboard = new KeyboardShortcuts(host, this.win, () => { this.lastEmptyMouseClick = null; });
    this.sessionHost = {
      get canvas() { return host.canvas; },
      tool: () => host.tool(), layoutLocked: () => host.layoutLocked(), handlesMouse: () => host.handlesMouse(),
      isTrackpadActive: () => this.isTrackpadActive(), setPanning: (on) => host.setPanning(on),
      showGuides: (guides, pulse) => host.showGuides(guides, pulse), showMarquee: (box) => host.showMarquee(box),
      showCutTrail: (trail, ids) => host.showCutTrail?.(trail, ids), onDismissFocus: () => host.onDismissFocus(),
    };
    el.addEventListener("pointerdown", this.onDown, true);
    el.addEventListener("mousedown", this.onMouseDown, true);
    el.addEventListener("auxclick", this.onAuxClick, true);
    el.addEventListener("wheel", this.onWheel, { capture: true, passive: false });
    this.win.addEventListener("mouseup", this.onMouseUp, true);
    for (const type of ["click", "dblclick", "contextmenu"]) this.win.addEventListener(type, this.onSyntheticClick, true);
  }

  destroy(): void {
    const el = this.host.canvas.wrapperEl;
    for (const [t, fn] of [["pointerdown", this.onDown], ["mousedown", this.onMouseDown], ["auxclick", this.onAuxClick], ["wheel", this.onWheel]] as const) {
      el.removeEventListener(t, fn as EventListener, true);
    }
    this.win.removeEventListener("mouseup", this.onMouseUp, true);
    for (const type of ["click", "dblclick", "contextmenu"]) this.win.removeEventListener(type, this.onSyntheticClick, true);
    if (this.single) {
      this.win.clearTimeout(this.single.timer);
      this.single.session?.cancel();
      if (this.single.longPressed) this.host.showMarquee(null);
      this.single = null;
    }
    this.pinch = null; this.pointers.clear(); this.swallowMouse = false;
    this.detachWindow(); this.wheel.destroy();
    this.host.setPanning(false); this.host.setInteracting(false);
    this.keyboard.destroy();
  }

  suppressClicks(ms = 450): void { this.suppressClicksUntil = Date.now() + ms; }
  get active(): boolean { return this.pointers.size > 0; }
  get detectedDevice(): DetectedInputDevice { return this.wheel.detectedDevice; }
  isTrackpadActive(): boolean { return isTrackpadProfileActive(this.host.wheelMode(), this.detectedDevice); }
  private get canvas(): Canvas { return this.host.canvas; }

  private readonly onAuxClick = (ev: MouseEvent) => {
    if (ev.button === 1 && this.host.middleClickPan()) { ev.preventDefault(); ev.stopPropagation(); }
  };

  private isInsideScrollableCard(target: EventTarget | null): boolean {
    const el = targetElement(target);
    if (!el) return false;
    const node = nodeFromTarget(this.canvas, el);
    if (!node) return false;
    if (node.isEditing) return true;
    if (!node.nodeEl.hasClass("is-focused") && !this.canvas.selection.has(node)) return false;
    const scroller = el.closest<HTMLElement>(".markdown-preview-view, .cm-scroller, .canvas-node-content");
    return !!scroller && (scroller.scrollHeight > scroller.clientHeight + 2 || scroller.scrollWidth > scroller.clientWidth + 2);
  }

  private readonly onWheel = (ev: WheelEvent) => {
    if (this.isInsideScrollableCard(ev.target)) return;
    ev.preventDefault(); ev.stopPropagation();
    this.lastEmptyMouseClick = null;
    this.wheel.handleWheel(ev, this.pointers.size > 0);
  };

  private readonly onMouseDown = (ev: MouseEvent) => {
    if (this.swallowMouse && (ev.button === 0 || ev.button === 1)) { ev.preventDefault(); ev.stopPropagation(); }
  };
  private readonly onMouseMove = (ev: MouseEvent) => { if (this.swallowMouse) ev.stopPropagation(); };
  private readonly onMouseUp = (ev: MouseEvent) => {
    if ((ev.button === 0 || ev.button === 1) && (this.swallowMouse || Date.now() < this.swallowMouseUpUntil)) {
      this.swallowMouseUpUntil = 0; ev.preventDefault(); ev.stopPropagation();
    }
  };

  private readonly onSyntheticClick = (ev: Event) => {
    if (!this.host.canvas.wrapperEl.contains(ev.target as Node)) return;
    if (ev.type === "contextmenu" && this.lastPointerType === "mouse") {
      if (Date.now() < this.suppressContextMenuUntil) { ev.preventDefault(); ev.stopPropagation(); }
      return;
    }
    if (Date.now() < this.suppressClicksUntil || this.active) { ev.preventDefault(); ev.stopPropagation(); }
  };

  private shouldHandle(ev: PointerEvent, target: GestureTarget): boolean {
    const el = targetElement(ev.target);
    const node = nodeFromTarget(this.canvas, el);
    if (ev.pointerType === "mouse" && ev.button === 0 && this.host.isXCutHeld() && !this.host.layoutLocked() && !this.canvas.readonly && !el?.closest(INTERACTIVE_SEL)) {
      return true;
    }
    return shouldInterceptPointer({
      pointerType: ev.pointerType, button: ev.button, tool: this.host.tool(), layoutLocked: this.host.layoutLocked(),
      mouseGestures: this.host.handlesMouse(), middleClickPan: this.host.middleClickPan(),
      rightClickPan: shouldAllowRightClickPan(this.host.rightClickPan(), this.isTrackpadActive()),
      spacePan: this.host.isSpacePan(), isInteractiveEl: !!el?.closest(INTERACTIVE_SEL),
      isNativeHandle: !!el?.closest(NATIVE_HANDLE_SEL), isEditingNode: !!node?.isEditing,
      targetKind: target.kind, targetLocked: target.kind === "node" && isLocked(target.node),
    });
  }

  private readonly onDown = (ev: PointerEvent) => {
    if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
    this.wheel.armPointerBrake();
    const target = this.pointers.size === 0 ? this.resolveTarget(ev) : null;
    if (this.pointers.size === 0 && !this.shouldHandle(ev, target!)) { this.lastEmptyMouseClick = null; return; }
    if (this.pointers.size > 0 && ev.pointerType === "mouse") return;
    this.lastPointerType = ev.pointerType;
    const isRightPan = ev.pointerType === "mouse" && ev.button === 2;
    if (ev.pointerType === "mouse" && !isRightPan) { this.swallowMouse = true; this.swallowMouseUpUntil = 0; }
    if (!isRightPan) { ev.preventDefault(); ev.stopPropagation(); }
    const p = { x: ev.clientX, y: ev.clientY };
    this.pointers.set(ev.pointerId, p);
    if (this.pointers.size === 1) {
      this.attachWindow(); this.host.setInteracting(true); this.startSingle(ev, p, target!);
    } else if (this.pointers.size === 2) {
      this.endSingle(false);
      this.pinch = beginCanvasPinch(this.canvas, this.pointers.values());
    }
  };

  private attachWindow(): void {
    for (const [t, fn] of [["pointermove", this.onMove], ["pointerup", this.onUp], ["pointercancel", this.onUp], ["mousemove", this.onMouseMove]] as const) {
      this.win.addEventListener(t, fn as EventListener, true);
    }
  }

  private detachWindow(): void {
    for (const [t, fn] of [["pointermove", this.onMove], ["pointerup", this.onUp], ["pointercancel", this.onUp], ["mousemove", this.onMouseMove]] as const) {
      this.win.removeEventListener(t, fn as EventListener, true);
    }
  }

  private resolveTarget(ev: PointerEvent): GestureTarget {
    const node = nodeFromTarget(this.canvas, ev.target);
    if (node && (!isGroup(node) || (ev.target as Element).closest(".canvas-group-label"))) return { kind: "node", node };
    const edge = edgeFromTarget(this.canvas, ev.target);
    if (edge) return { kind: "edge", edge };
    const near = edgeNear(this.canvas, toCanvas(this.canvas, { x: ev.clientX, y: ev.clientY }), 18 / this.canvas.scale);
    return near && !node ? { kind: "edge", edge: near } : { kind: "background" };
  }

  private isEmptyHandClick(pointer: Pick<ActivePointer, "pointerType" | "button">, target: GestureTarget, spacePan: boolean): boolean {
    return pointer.pointerType === "mouse" && pointer.button === 0 && target.kind === "background" && !spacePan && this.host.tool() === "hand";
  }

  private startSingle(ev: PointerEvent, p: Point, target: GestureTarget): void {
    const now = Date.now();
    const spacePan = this.host.isSpacePan();
    const isDoubleClickEmpty =
      this.isEmptyHandClick(ev, target, spacePan) && this.host.doubleClickBoxSelect() &&
      this.lastEmptyMouseClick !== null && now - this.lastEmptyMouseClick.t <= DOUBLE_CLICK_MARQUEE_MS &&
      distance(p, this.lastEmptyMouseClick.p) <= DOUBLE_CLICK_MARQUEE_DIST;
    this.lastEmptyMouseClick = null;
    const s: ActivePointer = {
      id: ev.pointerId, button: ev.button, pointerType: ev.pointerType, spacePan,
      xCut: ev.pointerType === "mouse" && ev.button === 0 && this.host.isXCutHeld() && !this.host.layoutLocked() && !this.canvas.readonly,
      ctrlOrMeta: ev.ctrlKey || ev.metaKey, shiftKey: ev.shiftKey, shiftOrMod: ev.shiftKey || ev.ctrlKey || ev.metaKey,
      doubleClickEmpty: isDoubleClickEmpty, start: p, downTime: performance.now(),
      wasSelected: target.kind === "node" ? this.canvas.selection.has(target.node) : target.kind === "edge" ? this.canvas.selection.has(target.edge) : false,
      target, longPressed: false, timer: 0, session: null,
    };
    if (ev.pointerType !== "mouse") s.timer = this.win.setTimeout(() => this.onLongPress(s), LONG_PRESS_MS);
    this.single = s;
  }

  private onLongPress(s: ActivePointer): void {
    if (this.single !== s || s.session) return;
    s.longPressed = true;
    navigator.vibrate?.(20);
    if (s.target.kind === "node") this.canvas.toggleSelect(s.target.node);
    else if (s.target.kind === "edge") this.canvas.toggleSelect(s.target.edge);
    else this.host.showMarquee({ left: s.start.x, top: s.start.y, width: 0, height: 0 });
  }

  private readonly onMove = (ev: PointerEvent) => {
    if (!this.pointers.has(ev.pointerId)) return;
    ev.preventDefault();
    if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
    const p = { x: ev.clientX, y: ev.clientY };
    this.pointers.set(ev.pointerId, p);
    if (this.pinch) {
      if (this.pointers.size >= 2) applyCanvasPinch(this.canvas, this.pinch, this.pointers.values());
      return;
    }
    const s = this.single;
    if (!s || s.id !== ev.pointerId) return;
    if (!s.session) {
      const slop = resolveDragSlop({ pointerType: s.pointerType, isTrackpad: this.isTrackpadActive(), targetKind: s.target.kind, isAlreadySelected: s.wasSelected });
      if (distance(p, s.start) <= slop) return;
      this.win.clearTimeout(s.timer);
      s.session = createGestureSession({
        host: this.sessionHost, pointerType: s.pointerType, button: s.button, spacePan: s.spacePan,
        xCut: s.xCut, ctrlOrMeta: s.ctrlOrMeta, shiftKey: s.shiftKey, shiftOrMod: s.shiftOrMod,
        longPressed: s.longPressed, doubleClickEmpty: s.doubleClickEmpty, startClient: s.start,
        downTime: s.downTime, wasSelected: s.wasSelected, target: s.target,
      });
    }
    s.session.move(p, { shiftKey: ev.shiftKey, disableSnap: ev.ctrlKey || ev.metaKey });
  };

  private readonly onUp = (ev: PointerEvent) => {
    if (!this.pointers.has(ev.pointerId)) return;
    ev.preventDefault();
    this.pointers.delete(ev.pointerId);
    if (ev.pointerType === "mouse") { this.swallowMouse = false; this.swallowMouseUpUntil = Date.now() + 100; }
    this.suppressClicksUntil = Date.now() + 400;
    if (this.pinch) {
      if (this.pointers.size === 1) {
        const [id, p] = [...this.pointers.entries()][0];
        this.pinch = null;
        this.single = {
          id, button: 0, pointerType: "touch", spacePan: false, xCut: false, ctrlOrMeta: false, shiftKey: false,
          shiftOrMod: false, doubleClickEmpty: false, start: p, downTime: performance.now(), wasSelected: false,
          target: { kind: "background" }, longPressed: false, timer: 0, session: new PanSession(this.sessionHost, p),
        };
      } else if (this.pointers.size === 0) {
        this.pinch = null; this.finish();
      }
      return;
    }
    if (this.single && this.single.id === ev.pointerId) this.endSingle(ev.type === "pointerup");
    if (this.pointers.size === 0) this.finish();
  };

  private finish(): void {
    this.detachWindow(); this.single = null; this.swallowMouse = false;
    this.host.setPanning(false); this.host.setInteracting(false);
  }

  private endSingle(commit: boolean): void {
    const s = this.single;
    if (!s) return;
    this.win.clearTimeout(s.timer);
    this.single = null;
    if (s.session) {
      const outcome = s.session.end(commit);
      if (s.button === 2) this.suppressContextMenuUntil = Date.now() + 300;
      if (outcome === "rollback-to-tap") this.tap(s);
      return;
    }
    if (s.longPressed) { this.host.showMarquee(null); return; }
    if (commit && s.button !== 1 && s.button !== 2) {
      if (!s.doubleClickEmpty && this.isEmptyHandClick(s, s.target, s.spacePan)) {
        this.lastEmptyMouseClick = { t: Date.now(), p: s.start };
      }
      this.tap(s);
    }
  }

  private tap(s: ActivePointer): void {
    const c = this.canvas;
    const key = s.target.kind === "node" ? s.target.node.id : s.target.kind === "edge" ? s.target.edge.id : "bg";
    const now = Date.now();
    const isDouble = !!this.lastTap && now - this.lastTap.t < DOUBLE_TAP_MS && this.lastTap.key === key && distance(this.lastTap.p, s.start) < 30;
    this.lastTap = isDouble ? null : { t: now, p: s.start, key };
    const t = s.target;
    const decision = resolveTapAction({
      pointerType: s.pointerType, tool: this.host.tool(), spacePan: s.spacePan, targetKind: t.kind, isDouble, shiftOrMod: s.shiftOrMod,
    });
    if (decision === "ignore-pan") return this.host.onDismissFocus();
    if (decision === "bg-tap") return this.host.onBackgroundTap();
    if (decision === "bg-double-tap") return this.host.onBackgroundDoubleTap(toCanvas(c, s.start));
    if (t.kind === "node") {
      if (decision === "activate") return this.host.onNodeActivate(t.node);
      if (decision === "toggle-select") return c.toggleSelect(t.node);
      const only = c.selection.size === 1 && c.selection.has(t.node);
      if (decision === "select-only-or-edit" && only && (t.node.getData() as { type: string }).type === "text" && !isLocked(t.node)) {
        return this.host.onNodeActivate(t.node);
      }
      return c.selectOnly(t.node);
    }
    if (t.kind === "edge") {
      if (isDouble && !s.shiftOrMod) { c.selectOnly(t.edge); return this.host.onEdgeActivate?.(t.edge); }
      if (decision === "toggle-select") return c.toggleSelect(t.edge);
      return c.selectOnly(t.edge);
    }
  }
}
