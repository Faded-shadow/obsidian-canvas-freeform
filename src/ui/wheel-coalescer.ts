import {
  applyPointerBrakeToWheelState,
  applyZoomDetent,
  classifyWheelEvent,
  createInitialWheelState,
  createZoomDetentState,
  wheelTimestamp,
  type DetectedInputDevice,
  type TrackpadFeelPreset,
  type WheelGestureState,
  type WheelNavigationMode,
} from "@spatial-atlas/engine";
import { Canvas } from "../canvas-types";
import { MAX_SCALE, MIN_SCALE, setView } from "../canvas-api";
import { clamp } from "../core/geometry";

const DEVICE_KEY = "canvas-freeform:last-input-device";

export interface WheelCoalescerHost {
  readonly canvas: Canvas;
  wheelMode(): WheelNavigationMode;
  trackpadPanGain?(): number;
  trackpadFeelPreset?(): TrackpadFeelPreset;
  onDetectedDeviceChange?(device: DetectedInputDevice): void;
  onZoomDetent100?(): void;
  setWheelNavigating?(on: boolean): void;
}

/**
 * rAF frame-coalesced wheel & trackpad pipeline for Canvas Freeform:
 * - Accumulates high-rate pan & pinch samples per vsync frame (allowing simultaneous pan + zoom).
 * - Applies 100% magnetic zoom detent during continuous pinch.
 * - Persists inferred input device per machine in localStorage.
 */
export class WheelCoalescer {
  private state: WheelGestureState = createInitialWheelState("unknown");
  private detent = createZoomDetentState();
  private pendingPanX = 0;
  private pendingPanY = 0;
  private pendingZoom: { expSum: number; clientX: number; clientY: number; allowDetent: boolean } | null = null;
  private rafId = 0;
  private wheelIdleTimer = 0;
  private wheelActive = false;
  private cachedRect: DOMRect | null = null;
  private lastEventTimestamp = 0;
  private physicalCtrlHeld = false;

  constructor(private readonly host: WheelCoalescerHost, private readonly win: Window) {
    try {
      const saved = win.localStorage?.getItem(DEVICE_KEY);
      if (saved === "trackpad" || saved === "mouse") this.state = createInitialWheelState(saved);
    } catch { /* ignore */ }
    win.addEventListener("keydown", this.onKeyDown, true);
    win.addEventListener("keyup", this.onKeyUp, true);
    win.addEventListener("blur", this.onBlur);
  }

  private readonly onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === "Control" || ev.code === "ControlLeft" || ev.code === "ControlRight") {
      this.physicalCtrlHeld = true;
    }
  };

  private readonly onKeyUp = (ev: KeyboardEvent): void => {
    if (ev.key === "Control" || ev.code === "ControlLeft" || ev.code === "ControlRight") {
      this.physicalCtrlHeld = false;
    }
  };

  private readonly onBlur = (): void => {
    this.physicalCtrlHeld = false;
  };

  get detectedDevice(): DetectedInputDevice { return this.state.detectedDevice ?? "unknown"; }

  armPointerBrake(): void {
    this.state = applyPointerBrakeToWheelState(this.state, performance.now());
  }

  handleWheel(ev: WheelEvent, isPointerDragging: boolean): void {
    const now = wheelTimestamp(ev.timeStamp, performance.now(), this.lastEventTimestamp);
    this.lastEventTimestamp = now;
    const { scale, wrapperEl } = this.host.canvas;
    const viewportWidth = this.cachedRect?.width ?? wrapperEl.clientWidth;
    const viewportHeight = this.cachedRect?.height ?? wrapperEl.clientHeight;
    const prevDevice = this.detectedDevice;
    const { deltaX, deltaY, deltaMode, ctrlKey, metaKey, shiftKey } = ev;
    if (!ctrlKey) this.physicalCtrlHeld = false;
    const decision = classifyWheelEvent(
      {
        deltaX, deltaY, deltaMode, ctrlKey, metaKey, shiftKey, timestamp: now,
        pageWidthPx: viewportWidth, pageHeightPx: viewportHeight,
        physicalCtrlHeld: ctrlKey && this.physicalCtrlHeld,
      },
      this.host.wheelMode(),
      this.state,
      { trackpadPanGain: this.host.trackpadPanGain?.(), isPointerDragging, scale, viewportWidth, viewportHeight,
        feelPreset: this.host.trackpadFeelPreset?.() ?? "pg-linear-calm" },
    );
    this.state = decision.nextState;
    if (decision.detectedDevice !== prevDevice && decision.detectedDevice !== "unknown") {
      try { this.win.localStorage?.setItem(DEVICE_KEY, decision.detectedDevice); } catch { /* ignore */ }
      this.host.onDetectedDeviceChange?.(decision.detectedDevice);
    }
    if (decision.action === "ignore") return;
    this.markWheelActive();
    if (decision.action === "pan") {
      this.pendingPanX += decision.panDx ?? 0;
      this.pendingPanY += decision.panDy ?? 0;
      this.scheduleFlush();
      return;
    }
    if (decision.zoomFactor !== undefined) {
      const expDelta = Math.log(Math.max(1e-4, decision.zoomFactor));
      const allowDetent = ctrlKey || metaKey;
      if (this.pendingZoom) {
        this.pendingZoom.expSum += expDelta;
        this.pendingZoom.clientX = ev.clientX;
        this.pendingZoom.clientY = ev.clientY;
        this.pendingZoom.allowDetent ||= allowDetent;
      } else {
        this.pendingZoom = { expSum: expDelta, clientX: ev.clientX, clientY: ev.clientY, allowDetent };
      }
      this.scheduleFlush();
    }
  }

  private markWheelActive(): void {
    if (!this.wheelActive) {
      this.wheelActive = true;
      this.cachedRect = null;
      this.host.setWheelNavigating?.(true);
    }
    this.win.clearTimeout(this.wheelIdleTimer);
    this.wheelIdleTimer = this.win.setTimeout(() => {
      this.wheelActive = false;
      this.cachedRect = null;
      this.host.setWheelNavigating?.(false);
    }, 150);
  }

  private scheduleFlush(): void {
    if (!this.rafId) this.rafId = this.win.requestAnimationFrame(this.flush);
  }

  private readonly flush = (time: number): void => {
    this.rafId = 0;
    const c = this.host.canvas;
    let x = c.x;
    let y = c.y;
    let scale = c.scale;
    let changed = false;

    if (this.pendingPanX !== 0 || this.pendingPanY !== 0) {
      x -= this.pendingPanX / scale;
      y -= this.pendingPanY / scale;
      this.pendingPanX = 0;
      this.pendingPanY = 0;
      changed = true;
    }

    const pz = this.pendingZoom;
    if (pz) {
      this.pendingZoom = null;
      const factor = Math.exp(pz.expSum);
      let nextScale = scale * factor;
      if (pz.allowDetent) {
        const res = applyZoomDetent(scale, factor, time, this.detent, 1.0);
        this.detent = res.nextState;
        nextScale = res.scale;
        if (res.justSnapped) this.host.onZoomDetent100?.();
      }
      nextScale = clamp(nextScale, MIN_SCALE, MAX_SCALE);
      if (Math.abs(nextScale - scale) >= 1e-6) {
        const rect = this.cachedRect ?? (this.cachedRect = c.wrapperEl.getBoundingClientRect());
        const cx = pz.clientX - (rect.left + rect.width / 2);
        const cy = pz.clientY - (rect.top + rect.height / 2);
        x = x + cx / scale - cx / nextScale;
        y = y + cy / scale - cy / nextScale;
        scale = nextScale;
        changed = true;
      }
    }

    if (changed) setView(c, x, y, scale);
  };

  destroy(): void {
    this.win.removeEventListener("keydown", this.onKeyDown, true);
    this.win.removeEventListener("keyup", this.onKeyUp, true);
    this.win.removeEventListener("blur", this.onBlur);
    this.physicalCtrlHeld = false;
    if (this.rafId) {
      this.win.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.win.clearTimeout(this.wheelIdleTimer);
    if (this.wheelActive) {
      this.wheelActive = false;
      this.host.setWheelNavigating?.(false);
    }
    this.cachedRect = null;
    this.pendingPanX = 0;
    this.pendingPanY = 0;
    this.pendingZoom = null;
  }
}
