import { animateView } from "../canvas-api";
import type { Canvas, CanvasNode } from "../canvas-types";
import { t } from "../i18n";
import { iconButton } from "./dom";

export class SearchBar {
  private readonly searchWrap: HTMLElement;
  private readonly searchInput: HTMLInputElement;
  private readonly searchCount: HTMLElement;
  private searchMatches: CanvasNode[] = [];
  private searchIndex = -1;
  private searchOpen = false;

  get isOpen(): boolean { return this.searchOpen; }

  constructor(root: HTMLElement, private readonly canvas: Canvas) {
    this.searchWrap = root.createDiv({ cls: "cp-search-bar" });
    this.searchInput = this.searchWrap.createEl("input", {
      cls: "cp-search-input",
      attr: { type: "search", placeholder: t("searchPlaceholder"), "aria-label": t("search") },
    });
    this.searchCount = this.searchWrap.createSpan({ cls: "cp-search-count" });
    iconButton(this.searchWrap, { icon: "x", label: t("cancel"), cls: "cp-search-close", onClick: () => this.toggleSearch(false) });

    this.searchInput.oninput = () => this.applySearch(this.searchInput.value);
    this.searchInput.onkeydown = (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        this.jumpSearchMatch(ev.shiftKey ? -1 : 1);
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        this.toggleSearch(false);
      }
    };
  }

  toggleSearch(force?: boolean): void {
    const next = force ?? !this.searchOpen;
    this.searchOpen = next;
    this.searchWrap.toggleClass("is-visible", next);
    if (next) {
      this.searchInput.focus();
      this.searchInput.select();
      this.applySearch(this.searchInput.value);
    } else {
      this.searchInput.value = "";
      this.clearSearchHighlights();
      this.searchInput.blur();
    }
  }

  clearSearchHighlights(): void {
    this.searchMatches = [];
    this.searchIndex = -1;
    this.searchCount.setText("");
    for (const n of this.canvas.nodes.values()) {
      n.nodeEl.removeClass("cp-search-dim", "cp-search-match");
    }
  }

  applySearch(raw: string): void {
    const q = raw.trim().toLowerCase();
    if (!q) {
      this.clearSearchHighlights();
      return;
    }
    const hits: CanvasNode[] = [];
    for (const n of this.canvas.nodes.values()) {
      const hay = [n.text ?? "", n.label ?? "", n.url ?? "", n.file?.basename ?? "", n.file?.path ?? ""].join(" ").toLowerCase();
      const matched = hay.includes(q);
      n.nodeEl.toggleClass("cp-search-match", matched);
      n.nodeEl.toggleClass("cp-search-dim", !matched);
      if (matched) hits.push(n);
    }
    this.searchMatches = hits;
    this.searchIndex = hits.length ? 0 : -1;
    this.searchCount.setText(hits.length ? `1/${hits.length}` : "0");
  }

  jumpSearchMatch(step: 1 | -1): void {
    if (!this.searchMatches.length) return;
    this.searchIndex = (this.searchIndex + step + this.searchMatches.length) % this.searchMatches.length;
    const node = this.searchMatches[this.searchIndex];
    this.searchCount.setText(`${this.searchIndex + 1}/${this.searchMatches.length}`);
    const b = node.getBBox();
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const targetZoom = Math.min(0, Math.max(this.canvas.zoom, -0.5));
    animateView(this.canvas, cx, cy, targetZoom);
    this.canvas.selectOnly(node);
  }

  destroy(): void {
    this.toggleSearch(false);
    this.searchInput.oninput = null;
    this.searchInput.onkeydown = null;
    this.searchWrap.empty();
    this.searchWrap.remove();
  }
}
