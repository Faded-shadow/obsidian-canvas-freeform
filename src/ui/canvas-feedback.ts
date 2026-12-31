import { animateView, toScreen } from "../canvas-api";
import type { Canvas } from "../canvas-types";
import type { Guide, Point } from "../core/geometry";

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Owns transient visual feedback layers over the canvas:
 * - `.cp-overlay` SVG (alignment guides, edge-cut laser trail, and connection drag lines)
 * - `.cp-marquee` selection rectangle
 * - `.cp-zoom-pill` scale indicator & 100% magnetic detent badge
 */
export class CanvasFeedback {
  readonly svg: SVGSVGElement;
  private readonly marqueeEl: HTMLElement;
  private readonly zoomPill: HTMLElement;
  private lastScale: number;
  private pillTimer = 0;

  constructor(private readonly root: HTMLElement, private readonly canvas: Canvas) {
    this.svg = root.ownerDocument.createElementNS(SVG_NS, "svg");
    this.svg.addClass("cp-overlay");
    root.appendChild(this.svg);

    this.marqueeEl = root.createDiv({ cls: "cp-marquee" });
    this.zoomPill = root.createDiv({ cls: "cp-zoom-pill" });
    this.zoomPill.addEventListener("click", () => animateView(this.canvas, this.canvas.x, this.canvas.y, 0));
    this.lastScale = canvas.scale;
  }

  syncScale(scale: number): void {
    if (Math.abs(scale - this.lastScale) <= 1e-4) return;
    this.lastScale = scale;
    this.zoomPill.setText(`${Math.round(scale * 100)}%`);
    this.zoomPill.addClass("is-visible");
    this.schedulePillHide();
  }

  flashDetent100(): void {
    this.zoomPill.setText("100%");
    this.zoomPill.addClass("is-visible", "is-detent");
    this.schedulePillHide();
  }

  private schedulePillHide(): void {
    this.root.win.clearTimeout(this.pillTimer);
    this.pillTimer = this.root.win.setTimeout(() => this.zoomPill.removeClass("is-visible", "is-detent"), 1200);
  }

  showGuides(guides: Guide[], snappedPulse = false): void {
    this.svg.querySelectorAll(".cp-guide").forEach((e) => e.remove());
    if (!guides.length) return;
    const rootRect = this.root.getBoundingClientRect();
    for (const g of guides) {
      const a = toScreen(this.canvas, g.axis === "x" ? { x: g.at, y: g.from } : { x: g.from, y: g.at });
      const b = toScreen(this.canvas, g.axis === "x" ? { x: g.at, y: g.to } : { x: g.to, y: g.at });
      const line = this.root.ownerDocument.createElementNS(SVG_NS, "line");
      line.addClass("cp-guide");
      if (snappedPulse) line.addClass("is-snapped");
      line.setAttribute("x1", String(a.x - rootRect.left));
      line.setAttribute("y1", String(a.y - rootRect.top));
      line.setAttribute("x2", String(b.x - rootRect.left));
      line.setAttribute("y2", String(b.y - rootRect.top));
      this.svg.appendChild(line);
    }
  }

  showMarquee(box: { left: number; top: number; width: number; height: number } | null): void {
    if (!box) {
      this.marqueeEl.removeClass("is-visible");
      return;
    }
    const rootRect = this.root.getBoundingClientRect();
    this.marqueeEl.addClass("is-visible");
    Object.assign(this.marqueeEl.style, {
      left: `${box.left - rootRect.left}px`,
      top: `${box.top - rootRect.top}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
    });
  }

  showCutTrail(trail: Point[], cutEdgeIds: ReadonlySet<string>): void {
    this.svg.querySelectorAll(".cp-cut-trail").forEach((el) => el.remove());
    for (const edge of this.canvas.edges.values()) {
      edge.lineGroupEl.toggleClass("cp-edge-cutting", cutEdgeIds.has(edge.id));
    }
    if (trail.length < 2) return;
    const rootRect = this.root.getBoundingClientRect();
    const d = trail
      .map((pt, idx) => {
        const sc = toScreen(this.canvas, pt, rootRect);
        return `${idx === 0 ? "M" : "L"}${Math.round(sc.x - rootRect.left)} ${Math.round(sc.y - rootRect.top)}`;
      })
      .join(" ");
    const path = this.root.ownerDocument.createElementNS(SVG_NS, "path");
    path.addClass("cp-cut-trail");
    path.setAttribute("d", d);
    this.svg.appendChild(path);
  }

  destroy(): void {
    this.root.win.clearTimeout(this.pillTimer);
    for (const edge of this.canvas.edges.values()) edge.lineGroupEl.removeClass("cp-edge-cutting");
    this.svg.remove();
    this.marqueeEl.remove();
    this.zoomPill.remove();
  }
}
