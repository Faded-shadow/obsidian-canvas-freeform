import { createLifecycleScope, type LifecycleScope } from "../core/lifecycle-scope";
import type { App, TFile } from "obsidian";
import type { Canvas, CanvasNode } from "../canvas-types";
import {
  applyCanvasPinch, beginCanvasPinch, type CanvasPinchState, ensureVaultFolder, setExtra, setView, toCanvas, uniqueVaultPath, viewRect,
} from "../canvas-api";
import type { Point } from "../core/geometry";
import {
  DRAW_COLORS, DrawTool, Stroke, TOOL_WIDTH, eraseAt, lassoSelect, parseDrawingSvg, simplify, strokePath, strokesBBox,
  strokesToSvg, translateStrokes, MARKER_OPACITY,
} from "../core/drawing";
import { t } from "../i18n";
import type { CanvasFreeformHost } from "../plugin-contract";
import { divider, iconButton, Popover } from "./dom";

export interface DrawControllerHost {
  readonly app: App;
  readonly canvas: Canvas;
  readonly root: HTMLElement;
  readonly plugin: Pick<CanvasFreeformHost, "settings" | "saveSettings">;
  exitDraw(commit: boolean): Promise<void>;
}

const SVG_NS = "http://www.w3.org/2000/svg";

export function isSvgFile(file: TFile | undefined): boolean {
  return file?.extension.toLowerCase() === "svg";
}

interface Editing {
  node: CanvasNode;
  file: TFile;
}

/** Full-screen drawing layer. Strokes live in canvas coordinates and are saved as an SVG file node. */
export class DrawMode {
  private layer: HTMLElement;
  private svg: SVGSVGElement;
  private group: SVGGElement;
  private bar: HTMLElement;
  private strokes: Stroke[] = [];
  private history: Stroke[][] = [];
  private tool: DrawTool = "pen";
  private color = DRAW_COLORS[0];
  private current: { id: number; stroke?: Stroke; lasso?: Point[]; moveFrom?: Point } | null = null;
  private selected = new Set<number>();
  private touches = new Map<number, Point>();
  private pinch: CanvasPinchState | null = null;
  private pan: { id: number; start: Point; view: Point } | null = null;
  private editing: Editing | null = null;
  private lassoEl: SVGPathElement | null = null;
  private buttons = new Map<string, HTMLButtonElement>();
  private colorBtn!: HTMLButtonElement;
  private popover: Popover | null = null;

  private readonly scope: LifecycleScope;

  constructor(private readonly ctrl: DrawControllerHost, parent?: LifecycleScope) {
    this.scope = createLifecycleScope(parent);
    const root = ctrl.root;
    this.layer = root.createDiv({ cls: "cp-draw-layer" });
    this.svg = this.layer.ownerDocument.createElementNS(SVG_NS, "svg");
    this.svg.addClass("cp-draw-svg");
    this.group = this.layer.ownerDocument.createElementNS(SVG_NS, "g");
    this.svg.appendChild(this.group);
    this.layer.appendChild(this.svg);
    this.bar = root.createDiv({ cls: "cp-toolbar cp-draw-toolbar" });
    this.buildBar();
    this.layer.addEventListener("pointerdown", this.onDown);
    this.layer.addEventListener("pointermove", this.onMove);
    this.layer.addEventListener("pointerup", this.onUp);
    this.layer.addEventListener("pointercancel", this.onUp);
    this.scope.onDispose(() => this.cleanup());
    this.layer.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  /** Loads an existing drawing node for editing. */
  async load(node: CanvasNode, file: TFile): Promise<boolean> {
    if (!this.scope.isAlive() || !isSvgFile(file)) return false;
    const text = await this.ctrl.app.vault.read(file);
    if (!this.scope.isAlive() || !isSvgFile(file)) return false;
    const local = parseDrawingSvg(text);
    if (!local) return false;
    const w = Number(/width="([\d.]+)"/.exec(text)?.[1] ?? node.width);
    const h = Number(/height="([\d.]+)"/.exec(text)?.[1] ?? node.height);
    const sx = node.width / w;
    const sy = node.height / h;
    this.strokes = local.map((s) => ({
      ...s,
      width: s.width * Math.sqrt(sx * sy),
      points: s.points.map((p) => ({ x: node.x + p.x * sx, y: node.y + p.y * sy })),
    }));
    this.editing = { node, file };
    node.nodeEl.addClass("cp-hidden");
    this.render();
    return true;
  }

  private buildBar(): void {
    const tools: [DrawTool, string, string][] = [
      ["pen", "pen", t("pen")],
      ["marker", "highlighter", t("marker")],
      ["eraser", "eraser", t("eraser")],
      ["lasso", "lasso", t("lasso")],
    ];
    for (const [tool, ic, label] of tools) {
      this.buttons.set(tool, iconButton(this.bar, { icon: ic, label, onClick: () => this.setTool(tool) }));
    }
    divider(this.bar);
    const colorBtn = this.bar.createEl("button", { cls: "cp-swatch cp-swatch-current" });
    colorBtn.setAttr("aria-label", t("color"));
    this.colorBtn = colorBtn;
    colorBtn.addEventListener("click", () => {
      if (this.popover) return this.popover.close();
      this.popover = new Popover(this.ctrl.root, colorBtn, (el, close) => {
        for (const c of DRAW_COLORS) {
          const b = el.createEl("button", { cls: "cp-swatch" });
          b.style.setProperty("--cp-swatch", c);
          b.setAttr("aria-label", c);
          b.toggleClass("is-active", c === this.color);
          b.addEventListener("click", () => {
            this.color = c;
            if (this.tool === "eraser" || this.tool === "lasso") this.setTool("pen");
            this.recolorSelection();
            this.updateBar();
            close();
          });
        }
      }, () => (this.popover = null), "cp-color-popover");
    });
    divider(this.bar);
    this.buttons.set("finger", iconButton(this.bar, {
      icon: "pointer", label: t("fingerDraw"),
      onClick: () => {
        this.ctrl.plugin.settings.fingerDraw = !this.ctrl.plugin.settings.fingerDraw;
        void this.ctrl.plugin.saveSettings().then(() => {
          if (this.scope.isAlive()) this.updateBar();
        });
      },
    }));
    this.buttons.set("undo", iconButton(this.bar, { icon: "undo-2", label: t("undo"), onClick: () => this.undo() }));
    divider(this.bar);
    iconButton(this.bar, { icon: "x", label: t("cancel"), onClick: () => void this.ctrl.exitDraw(false) });
    iconButton(this.bar, { icon: "check", label: t("done"), cls: "mod-cta", onClick: () => void this.ctrl.exitDraw(true) });
    this.updateBar();
  }

  private setTool(tool: DrawTool): void {
    this.tool = tool;
    if (tool !== "lasso") this.selected.clear();
    this.render();
    this.updateBar();
  }

  private updateBar(): void {
    for (const [k, b] of this.buttons) {
      const on = k === this.tool || (k === "finger" && this.ctrl.plugin.settings.fingerDraw);
      b.toggleClass("is-active", on);
    }
    this.buttons.get("undo")!.disabled = this.history.length === 0;
    this.colorBtn.style.setProperty("--cp-swatch", this.color);
  }

  private snapshot(): void {
    this.history.push(this.strokes.map((s) => ({ ...s, points: [...s.points] })));
    if (this.history.length > 100) this.history.shift();
  }

  private undo(): void {
    const prev = this.history.pop();
    if (!prev) return;
    this.strokes = prev;
    this.selected.clear();
    this.render();
    this.updateBar();
  }

  private recolorSelection(): void {
    if (!this.selected.size) return;
    this.snapshot();
    this.strokes = this.strokes.map((s, i) => (this.selected.has(i) ? { ...s, color: this.color } : s));
    this.render();
  }

  private draws(ev: PointerEvent): boolean {
    return ev.pointerType !== "touch" || this.ctrl.plugin.settings.fingerDraw;
  }

  private pos(ev: PointerEvent): Point {
    return toCanvas(this.ctrl.canvas, { x: ev.clientX, y: ev.clientY });
  }

  private onDown = (ev: PointerEvent) => {
    ev.preventDefault();
    if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
    this.layer.setPointerCapture(ev.pointerId);
    if (ev.pointerType === "touch") this.touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (ev.pointerType === "touch" && this.touches.size >= 2) {
      // Two fingers always navigate; drop a stroke that was just started by the first finger.
      if (this.current?.stroke && this.current.stroke.points.length < 6) this.cancelCurrent();
      this.pan = null;
      this.pinch = beginCanvasPinch(this.ctrl.canvas, this.touches.values());
      return;
    }
    if (!this.draws(ev)) {
      const c = this.ctrl.canvas;
      this.pan = { id: ev.pointerId, start: { x: ev.clientX, y: ev.clientY }, view: { x: c.x, y: c.y } };
      return;
    }
    if (this.current) return;
    const p = this.pos(ev);
    if (this.tool === "pen" || this.tool === "marker") {
      this.snapshot();
      const stroke: Stroke = { tool: this.tool, color: this.color, width: TOOL_WIDTH[this.tool], points: [p] };
      this.strokes.push(stroke);
      this.current = { id: ev.pointerId, stroke };
    } else if (this.tool === "eraser") {
      this.snapshot();
      this.current = { id: ev.pointerId };
      this.erase(p);
    } else if (this.tool === "lasso") {
      const box = this.selectionBox();
      if (box && p.x >= box.minX && p.x <= box.maxX && p.y >= box.minY && p.y <= box.maxY) {
        this.snapshot();
        this.current = { id: ev.pointerId, moveFrom: p };
      } else {
        this.selected.clear();
        this.current = { id: ev.pointerId, lasso: [p] };
      }
    }
    this.render();
  };

  private onMove = (ev: PointerEvent) => {
    if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
    if (ev.pointerType === "touch" && this.touches.has(ev.pointerId)) this.touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    const c = this.ctrl.canvas;
    if (this.pinch && this.touches.size >= 2) {
      applyCanvasPinch(c, this.pinch, this.touches.values());
      return;
    }
    if (this.pan && this.pan.id === ev.pointerId) {
      setView(c, this.pan.view.x - (ev.clientX - this.pan.start.x) / c.scale, this.pan.view.y - (ev.clientY - this.pan.start.y) / c.scale, c.scale);
      return;
    }
    const cur = this.current;
    if (!cur || cur.id !== ev.pointerId) return;
    const events = ev.getCoalescedEvents?.() ?? [ev];
    for (const e of events.length ? events : [ev]) {
      if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) continue;
      const p = this.pos(e);
      if (cur.stroke) cur.stroke.points.push(p);
      else if (cur.lasso) cur.lasso.push(p);
      else if (cur.moveFrom) {
        const dx = p.x - cur.moveFrom.x;
        const dy = p.y - cur.moveFrom.y;
        this.strokes = this.strokes.map((s, i) => (this.selected.has(i) ? translateStrokes([s], dx, dy)[0] : s));
        cur.moveFrom = p;
      } else if (this.tool === "eraser") this.erase(p);
    }
    this.render();
  };

  private onUp = (ev: PointerEvent) => {
    this.touches.delete(ev.pointerId);
    if (this.pinch) {
      if (this.touches.size < 2) this.pinch = null;
      return;
    }
    if (this.pan?.id === ev.pointerId) {
      this.pan = null;
      return;
    }
    const cur = this.current;
    if (!cur || cur.id !== ev.pointerId) return;
    this.current = null;
    if (cur.stroke) {
      cur.stroke.points = simplify(cur.stroke.points, 1 / this.ctrl.canvas.scale);
    } else if (cur.lasso) {
      this.selected = new Set(lassoSelect(this.strokes, cur.lasso));
    } else if (cur.moveFrom && this.history.length) {
      // Discard the snapshot when the selection was only tapped.
    }
    this.render();
    this.updateBar();
  };

  private cancelCurrent(): void {
    if (this.current?.stroke) {
      this.strokes = this.strokes.filter((s) => s !== this.current!.stroke);
      this.history.pop();
    }
    this.current = null;
    this.render();
  }

  private erase(p: Point): void {
    this.strokes = eraseAt(this.strokes, p, 8 / this.ctrl.canvas.scale);
  }

  private selectionBox() {
    if (!this.selected.size) return null;
    return strokesBBox(this.strokes.filter((_, i) => this.selected.has(i)));
  }

  /** Re-applies the canvas viewport transform; called every frame by the controller. */
  sync(): void {
    const c = this.ctrl.canvas;
    const r = viewRect(c);
    const root = this.ctrl.root.getBoundingClientRect();
    const cx = r.left - root.left + r.width / 2;
    const cy = r.top - root.top + r.height / 2;
    this.group.setAttribute("transform", `translate(${cx} ${cy}) scale(${c.scale}) translate(${-c.x} ${-c.y})`);
  }

  private render(): void {
    const doc = this.layer.ownerDocument;
    this.group.empty();
    this.strokes.forEach((s, i) => {
      const path = doc.createElementNS(SVG_NS, "path");
      path.setAttribute("d", strokePath(s.points));
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", s.color);
      path.setAttribute("stroke-width", String(s.width));
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      if (s.tool === "marker") path.setAttribute("stroke-opacity", String(MARKER_OPACITY));
      if (this.selected.has(i)) path.addClass("cp-stroke-selected");
      this.group.appendChild(path);
    });
    const lasso = this.current?.lasso;
    if (lasso && lasso.length > 1) {
      this.lassoEl = doc.createElementNS(SVG_NS, "path");
      this.lassoEl.setAttribute("d", `${strokePath(lasso)} Z`);
      this.lassoEl.addClass("cp-lasso-path");
      this.group.appendChild(this.lassoEl);
    }
    const box = this.selectionBox();
    if (box) {
      const rect = doc.createElementNS(SVG_NS, "rect");
      rect.setAttribute("x", String(box.minX));
      rect.setAttribute("y", String(box.minY));
      rect.setAttribute("width", String(box.maxX - box.minX));
      rect.setAttribute("height", String(box.maxY - box.minY));
      rect.addClass("cp-lasso-box");
      this.group.appendChild(rect);
    }
    this.sync();
  }

  /** Writes the drawing to the vault and places/updates its canvas node. */
  async commit(): Promise<void> {
    if (!this.scope.isAlive()) return;
    const c = this.ctrl.canvas;
    const app = this.ctrl.app;
    const out = strokesToSvg(this.strokes);
    if (this.editing) {
      const { node, file } = this.editing;
      if (!isSvgFile(file)) throw new Error("Drawing attachment must be an SVG");
      if (!out) {
        node.nodeEl.removeClass("cp-hidden");
        c.removeNode(node);
        c.requestSave();
        return;
      }
      await app.vault.modify(file, out.svg);
      if (!this.scope.isAlive()) return;
      node.nodeEl.removeClass("cp-hidden");
      node.moveAndResize({ x: out.bbox.minX, y: out.bbox.minY, width: out.bbox.maxX - out.bbox.minX, height: out.bbox.maxY - out.bbox.minY });
      // Force the embed to reload the changed image.
      const img = node.nodeEl.querySelector("img");
      if (img) img.src = `${app.vault.getResourcePath(file)}`;
      c.requestSave();
      return;
    }
    if (!out) return;
    const stamp = window.moment().format("YYYYMMDD-HHmmss");
    const stem = `Drawing ${stamp}`;
    const folder = this.ctrl.plugin.settings.drawingFolder.trim();
    let path: string;
    if (folder) {
      const dir = await ensureVaultFolder(app, folder);
      if (!this.scope.isAlive()) return;
      path = await uniqueVaultPath(app, `${dir}/${stem}`, "svg");
    } else {
      path = await app.fileManager.getAvailablePathForAttachment(`${stem}.svg`, c.view.file?.path);
    }
    if (!this.scope.isAlive()) return;
    const file = await app.vault.create(path, out.svg);
    if (!this.scope.isAlive()) return;
    const node = c.createFileNode({
      pos: { x: out.bbox.minX, y: out.bbox.minY },
      size: { width: out.bbox.maxX - out.bbox.minX, height: out.bbox.maxY - out.bbox.minY },
      file,
      focus: false,
    });
    setExtra(node, "cpDrawing", true);
    c.requestSave();
  }

  destroy(): void {
    this.scope.dispose();
  }

  private cleanup(): void {
    this.popover?.close();
    if (this.editing) this.editing.node.nodeEl.removeClass("cp-hidden");
    this.layer.remove();
    this.bar.remove();
  }
}


