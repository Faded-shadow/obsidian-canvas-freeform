import type { Canvas } from "../canvas-types";
import type { ToolMode } from "../core/gesture-policy";

export const INTERACTIVE_SEL = "input, textarea, select, [contenteditable=true], .canvas-path-label-wrapper.is-editing";

export interface KeyboardHost {
  readonly canvas: Canvas;
  setTool(tool: ToolMode): void;
  toggleLayoutLock(): void;
  isSpacePan(): boolean;
  setSpacePan(on: boolean): void;
  isXCutHeld(): boolean;
  setXCutHeld(on: boolean): void;
  onReturnToAtlas(): boolean;
  onZoomToFit(): void;
  onZoomToSelection(): void;
  onZoom100(): void;
  onStepZoom(factor: number): void;
  onNudgeSelection(dx: number, dy: number): void;
  onGrowChild?(): void;
  onGrowSibling?(): void;
  onQuickTreeArrange?(): void;
  onCopyOutline?(): void;
  onPromoteToNote?(): void;
  onOpenSearch(): void;
  onEscape(): boolean;
}

export class KeyboardShortcuts {
  constructor(private readonly host: KeyboardHost, private readonly win: Window, private readonly onBlur: () => void) {
    win.addEventListener("keydown", this.onKeyDown, true);
    win.addEventListener("keyup", this.onKeyUp, true);
    win.addEventListener("blur", this.onWindowBlur);
  }

  destroy(): void {
    this.win.removeEventListener("keydown", this.onKeyDown, true);
    this.win.removeEventListener("keyup", this.onKeyUp, true);
    this.win.removeEventListener("blur", this.onWindowBlur);
    this.host.setSpacePan(false);
    this.host.setXCutHeld(false);
  }

  private onKeyUp = (ev: KeyboardEvent) => {
    if (ev.code === "Space" && this.host.isSpacePan()) this.host.setSpacePan(false);
    if (ev.code === "KeyX" && this.host.isXCutHeld()) this.host.setXCutHeld(false);
  };

  private onWindowBlur = () => {
    this.onBlur();
    if (this.host.isSpacePan()) this.host.setSpacePan(false);
    if (this.host.isXCutHeld()) this.host.setXCutHeld(false);
  };

  private onKeyDown = (ev: KeyboardEvent) => {
    const { canvas } = this.host;
    if (!canvas.wrapperEl.closest(".workspace-leaf.mod-active")) return;
    const target = ev.target instanceof Element ? ev.target : null;
    const mod = ev.ctrlKey || ev.metaKey;

    if (mod && ev.key.toLowerCase() === "f" && !ev.altKey) {
      if (target?.closest(INTERACTIVE_SEL) && !target.closest(".cp-search-input")) return;
      ev.preventDefault();
      ev.stopPropagation();
      this.host.onOpenSearch();
      return;
    }

    // P0: Continuous mind-map combos even while inline-editing a single text card (Tab -> child, Ctrl+Enter -> sibling)
    const editingNodes = [...canvas.nodes.values()].filter((n) => n.isEditing);
    if (editingNodes.length === 1 && !canvas.readonly && !ev.isComposing && ev.keyCode !== 229) {
      const ed = editingNodes[0];
      if (!ev.altKey && ((mod && !ev.shiftKey && ev.key === "Enter") || (!mod && !ev.shiftKey && ev.key === "Tab" && !target?.closest(".cm-active.HyperMD-list-line")))) {
        ev.preventDefault();
        ev.stopPropagation();
        ed.blur();
        canvas.selectOnly(ed);
        if (ev.key === "Tab") this.host.onGrowChild?.();
        else this.host.onGrowSibling?.();
        return;
      }
    }

    if (target?.closest(INTERACTIVE_SEL)) return;
    if (editingNodes.length > 0) return;

    if (ev.code === "KeyX" && !mod && !ev.altKey && !ev.shiftKey && !ev.repeat && !canvas.readonly) {
      this.host.setXCutHeld(true);
      ev.preventDefault();
      return;
    }
    if (mod && ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === "t" && !canvas.readonly) {
      ev.preventDefault();
      ev.stopPropagation();
      this.host.onQuickTreeArrange?.();
      return;
    }
    if (mod && ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === "c") {
      ev.preventDefault();
      ev.stopPropagation();
      this.host.onCopyOutline?.();
      return;
    }
    if (!mod && ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === "p" && !canvas.readonly) {
      ev.preventDefault();
      ev.stopPropagation();
      this.host.onPromoteToNote?.();
      return;
    }

    if (ev.code === "Space" && !mod && !ev.altKey) {
      if (!ev.repeat) this.host.setSpacePan(true);
      return;
    }

    if (ev.key === "Escape") {
      if (this.host.onEscape()) {
        ev.preventDefault();
        ev.stopPropagation();
      }
      return;
    }

    if (mod && ev.code === "Digit0") {
      ev.preventDefault();
      ev.stopPropagation();
      this.host.onZoom100();
      return;
    }
    if (!mod && !ev.altKey && ev.shiftKey && ev.code === "Digit1") {
      ev.preventDefault();
      ev.stopPropagation();
      this.host.onZoomToFit();
      return;
    }
    if (!mod && !ev.altKey && ev.shiftKey && ev.code === "Digit2") {
      ev.preventDefault();
      ev.stopPropagation();
      this.host.onZoomToSelection();
      return;
    }
    if (!ev.altKey && (ev.key === "+" || ev.key === "=")) {
      ev.preventDefault();
      ev.stopPropagation();
      this.host.onStepZoom(1.18);
      return;
    }
    if (!ev.altKey && ev.key === "-") {
      ev.preventDefault();
      ev.stopPropagation();
      this.host.onStepZoom(1 / 1.18);
      return;
    }
    if (!mod && ev.altKey && ev.key === "ArrowLeft") {
      if (!this.host.onReturnToAtlas()) return;
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    if (!mod && !ev.altKey && !ev.shiftKey && ev.key === "Tab" && canvas.selection.size === 1 && !canvas.readonly) {
      ev.preventDefault();
      ev.stopPropagation();
      this.host.onGrowChild?.();
      return;
    }
    if (!mod && !ev.altKey && ((ev.shiftKey && ev.key === "Enter") || (!ev.shiftKey && ev.key === "\\")) && canvas.selection.size === 1 && !canvas.readonly) {
      ev.preventDefault();
      ev.stopPropagation();
      this.host.onGrowSibling?.();
      return;
    }
    if (!mod && !ev.altKey && !ev.shiftKey) {
      const lower = ev.key.toLowerCase();
      if (lower === "h" || lower === "v") {
        ev.preventDefault();
        this.host.setTool(lower === "h" ? "hand" : "select");
        return;
      }
      if (lower === "l") {
        ev.preventDefault();
        this.host.toggleLayoutLock();
        return;
      }
    }
    if (!mod && !ev.altKey && canvas.selection.size > 0 && !canvas.readonly) {
      const step = ev.shiftKey ? 40 : 10;
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        this.host.onNudgeSelection(0, -step);
      } else if (ev.key === "ArrowDown") {
        ev.preventDefault();
        this.host.onNudgeSelection(0, step);
      } else if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        this.host.onNudgeSelection(-step, 0);
      } else if (ev.key === "ArrowRight") {
        ev.preventDefault();
        this.host.onNudgeSelection(step, 0);
      }
    }
  };
}
