import { adjacentSpot, createEdge, isLocked, nodeFromTarget, setExtra, toCanvas, toScreen } from "../canvas-api";
import { Canvas, CanvasNode, isGroup, nodeType } from "../canvas-types";
import { Point, Side, facingSide, oppositeSide, sideAnchor } from "../core/geometry";
import { t } from "../i18n";
import { icon } from "./dom";

const SIDES: Side[] = ["top", "right", "bottom", "left"];
const HANDLE_GAP = 26;

export class NodeHandles {
  private readonly handles: HTMLElement;
  private cancelDrag: (() => void) | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly canvas: Canvas,
    private readonly overlaySvg: SVGSVGElement,
    private readonly afterCreate: (node: CanvasNode) => void,
    private readonly suppressClicks: () => void,
  ) {
    this.handles = root.createDiv({ cls: "cp-handles" });
  }

  get isDragging(): boolean { return !!this.cancelDrag; }
  get clearance(): number { return this.handles.childElementCount ? HANDLE_GAP + 26 : 14; }

  setVisible(visible: boolean): void {
    this.handles.toggleClass("is-visible", visible);
  }

  position(L: number, T: number, R: number, B: number): void {
    if (!this.handles.childElementCount) return;
    const pos: Record<string, [number, number]> = {
      top: [(L + R) / 2, T - HANDLE_GAP],
      bottom: [(L + R) / 2, B + HANDLE_GAP],
      left: [L - HANDLE_GAP, (T + B) / 2],
      right: [R + HANDLE_GAP, (T + B) / 2],
    };
    this.handles.querySelectorAll<HTMLElement>(".cp-connect").forEach((h) => {
      const [x, y] = pos[h.dataset.side!];
      h.style.transform = `translate(${x}px, ${y}px)`;
    });
    const rs = this.handles.querySelector<HTMLElement>(".cp-resize");
    if (rs) rs.style.transform = `translate(${R}px, ${B}px)`;
  }

  connect(from: CanvasNode, side: Side, to: CanvasNode): void {
    if (from === to) return;
    createEdge(this.canvas, from, side, to, facingSide(to.getBBox(), from.getBBox()));
  }

  /** Creates a node next to `from` on `side` (or centred on `at`) and connects it. */
  createConnected(from: CanvasNode, side: Side, at?: Point): CanvasNode {
    const c = this.canvas;
    const src = from.unknownData ?? {};
    const isText = nodeType(from) === "text";
    const w = isText ? from.width : 250;
    const h = isText ? from.height : 100;
    const pos: Point = at ? { x: at.x - w / 2, y: at.y - h / 2 } : adjacentSpot(c, from.getBBox(), side, { width: w, height: h });
    const node = c.createTextNode({ pos, size: { width: w, height: h }, text: "", focus: false });
    if (isText) {
      if (from.color) node.setColor(from.color);
      setExtra(node, "cpShape", src.cpShape);
      setExtra(node, "cpSticky", src.cpSticky);
    }
    createEdge(c, from, side, node, at ? facingSide(node.getBBox(), from.getBBox()) : oppositeSide(side));
    this.afterCreate(node);
    return node;
  }

  rebuild(node?: CanvasNode): void {
    this.cancelDrag?.();
    this.handles.empty();
    if (!node) return;
    for (const side of SIDES) {
      const h = this.handles.createDiv({ cls: `cp-handle cp-connect cp-${side}` });
      h.setAttr("aria-label", t("connect"));
      icon(h, { top: "arrow-up", right: "arrow-right", bottom: "arrow-down", left: "arrow-left" }[side]);
      h.dataset.side = side;
      this.bindConnectHandle(h, node, side);
    }
    if (!isLocked(node)) {
      const r = this.handles.createDiv({ cls: "cp-handle cp-resize" });
      r.setAttr("aria-label", t("resize"));
      this.bindResizeHandle(r, node);
    }
  }

  private bindConnectHandle(el: HTMLElement, node: CanvasNode, side: Side): void {
    el.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (this.isDragging) return;
      el.setPointerCapture(ev.pointerId);
      const start = { x: ev.clientX, y: ev.clientY };
      let moved = false;
      let target: CanvasNode | null = null;

      const line = this.root.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "path");
      line.addClass("cp-connect-line");
      this.overlaySvg.appendChild(line);
      const move = (e: PointerEvent) => {
        if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) moved = true;
        if (!moved) return;
        const root = this.root.getBoundingClientRect();
        const a = toScreen(this.canvas, sideAnchor(node.getBBox(), side));
        line.setAttribute("d", `M${a.x - root.left} ${a.y - root.top} L${e.clientX - root.left} ${e.clientY - root.top}`);
        const hit = this.nodeAt(e.clientX, e.clientY);
        target?.nodeEl.removeClass("cp-connect-target");
        target = hit && hit !== node ? hit : null;
        target?.nodeEl.addClass("cp-connect-target");
      };
      this.trackDrag(el, ev.pointerId, move, (e) => {
        line.remove();
        target?.nodeEl.removeClass("cp-connect-target");
        if (!e) return;
        if (!moved) this.createConnected(node, side);
        else if (target) this.connect(node, side, target);
        else if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 40) this.createConnected(node, side, toCanvas(this.canvas, { x: e.clientX, y: e.clientY }));
      });
    });
  }

  private bindResizeHandle(el: HTMLElement, node: CanvasNode): void {
    el.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (this.isDragging) return;
      el.setPointerCapture(ev.pointerId);
      const start = toCanvas(this.canvas, { x: ev.clientX, y: ev.clientY });
      const w0 = node.width;
      const h0 = node.height;
      const ratio = w0 / h0;
      const keepRatio = nodeType(node) === "file" && !!node.file && !["md", "pdf"].includes(node.file.extension);

      const move = (e: PointerEvent) => {
        const p = toCanvas(this.canvas, { x: e.clientX, y: e.clientY });
        let w = Math.max(50, w0 + p.x - start.x);
        let h = Math.max(50, h0 + p.y - start.y);
        if (keepRatio) h = w / ratio;
        if (this.canvas.options.snapToGrid) {
          w = Math.max(40, Math.round((node.x + w) / 20) * 20 - node.x);
          if (!keepRatio) h = Math.max(40, Math.round((node.y + h) / 20) * 20 - node.y);
        }
        node.resize({ width: w, height: h });
      };
      this.trackDrag(el, ev.pointerId, move, () => this.canvas.requestSave());
    });
  }

  private trackDrag(el: HTMLElement, id: number, move: (e: PointerEvent) => void, end: (up?: PointerEvent) => void): void {
    const onMove = (e: PointerEvent) => { if (e.pointerId === id) move(e); };
    const onEnd = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      this.suppressClicks();
      finish(e.type === "pointerup" ? e : undefined);
    };
    const finish = (up?: PointerEvent) => {
      this.cancelDrag = null;
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onEnd);
      el.removeEventListener("pointercancel", onEnd);
      el.removeEventListener("lostpointercapture", onEnd);
      if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
      end(up);
    };
    this.cancelDrag = finish;
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onEnd);
    el.addEventListener("pointercancel", onEnd);
    el.addEventListener("lostpointercapture", onEnd);
  }

  nodeAt(x: number, y: number): CanvasNode | null {
    for (const el of this.root.ownerDocument.elementsFromPoint(x, y)) {
      const n = nodeFromTarget(this.canvas, el);
      if (n && (!isGroup(n) || el.closest(".canvas-group-label"))) return n;
    }
    // Fall back to the smallest group under the point.
    const p = toCanvas(this.canvas, { x, y });
    const groups = [...this.canvas.nodes.values()].filter((n) => isGroup(n) && n.x <= p.x && p.x <= n.x + n.width && n.y <= p.y && p.y <= n.y + n.height);
    return groups.sort((a, b) => a.width * a.height - b.width * b.height)[0] ?? null;
  }

  destroy(): void {
    this.cancelDrag?.();
    this.handles.empty();
    this.handles.remove();
  }
}
