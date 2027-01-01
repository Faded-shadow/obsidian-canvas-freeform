import { getIcon, setIcon } from "obsidian";

const FALLBACK: Record<string, string> = {
  "bring-to-front": "arrow-up-to-line",
  "send-to-back": "arrow-down-to-line",
  spline: "activity",
  lasso: "circle-dashed",
  clapperboard: "film",
  "square-dashed": "square",
  "lock-open": "unlock",
  "copy-plus": "copy",
  "move-diagonal-2": "maximize-2",
};

export function icon(el: HTMLElement, name: string): void {
  el.empty();
  setIcon(el, getIcon(name) || !FALLBACK[name] ? name : FALLBACK[name]);
}

export interface ButtonOptions {
  icon: string;
  label: string;
  cls?: string;
  onClick: (ev: MouseEvent, el: HTMLButtonElement) => void;
}

/** Icon-only button; the label lives in aria-label only (see AGENTS.md design rules). */
export function iconButton(parent: HTMLElement, o: ButtonOptions): HTMLButtonElement {
  const b = parent.createEl("button", { cls: `cp-btn clickable-icon ${o.cls ?? ""}`.trim() });
  b.setAttr("aria-label", o.label);
  b.setAttr("data-tooltip-position", "top");
  b.dataset.icon = o.icon;
  icon(b, o.icon);
  b.addEventListener("click", (ev) => {
    ev.stopPropagation();
    o.onClick(ev, b);
  });
  return b;
}

export const divider = (parent: HTMLElement): HTMLElement => parent.createDiv({ cls: "cp-divider" });

/** Cross-window-safe EventTarget -> Element narrowing (works in popouts and all Obsidian versions). */
export function targetElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== "object") return null;
  return typeof (target as { closest?: unknown }).closest === "function" ? (target as Element) : null;
}

/** Small floating panel anchored to a button inside the plugin's overlay root. */
export class Popover {
  readonly el: HTMLElement;
  private closed = false;
  private readonly onDown = (ev: PointerEvent) => {
    if (!this.el.contains(ev.target as Node) && !this.anchor.contains(ev.target as Node)) this.close();
  };

  constructor(
    private readonly root: HTMLElement,
    private readonly anchor: HTMLElement,
    build: (el: HTMLElement, close: () => void) => void,
    private readonly onClose: () => void,
    cls = "",
  ) {
    this.el = root.createDiv({ cls: `cp-popover ${cls}`.trim() });
    build(this.el, () => this.close());
    this.position();
    anchor.addClass("is-active");
    root.ownerDocument.addEventListener("pointerdown", this.onDown, true);
  }

  position(): void {
    const r = this.root.getBoundingClientRect();
    const a = this.anchor.getBoundingClientRect();
    const w = this.el.offsetWidth;
    const h = this.el.offsetHeight;
    let left = a.left + a.width / 2 - w / 2 - r.left;
    left = Math.max(8, Math.min(r.width - w - 8, left));
    let top = a.top - r.top - h - 10;
    if (top < 8) top = a.bottom - r.top + 10;
    this.el.style.left = `${left}px`;
    this.el.style.top = `${top}px`;
  }

  close(): void {
    // A canvas leaf may already be detached when its controller is destroyed.
    if (this.closed) return;
    this.closed = true;
    this.root.ownerDocument.removeEventListener("pointerdown", this.onDown, true);
    this.anchor.removeClass("is-active");
    this.el.remove();
    this.onClose();
  }
}
