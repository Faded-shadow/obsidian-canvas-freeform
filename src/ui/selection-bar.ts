import { CANVAS_PRESET_COLORS, resolveCanvasColor } from "@spatial-atlas/engine";
import {
  bringToFront, canvasDirectedEdges, duplicateSelection, isLocked, selectedEdges, selectedNodes, selectionBBox, sendToBack, setExtra, toScreen,
} from "../canvas-api";
import { Canvas, CanvasNode, isEdge, isGroup, nodeType } from "../canvas-types";
import { AlignKind, Point, alignRects, distributeRects } from "../core/geometry";
import { arrangeCanvasRectsColumn, arrangeCanvasRectsTree } from "../core/structured-layout";
import type { EdgePathStyle } from "../core/edge-path";
import { ShapeKind, SHAPES, SHAPE_ICONS } from "../core/shapes";
import { syncDecorations } from "../decorations";
import { t, type I18nKey } from "../i18n";
import type { CanvasFreeformHost } from "../plugin-contract";
import { isSvgFile } from "./draw-mode";
import { divider, iconButton, Popover } from "./dom";
import type { TextPromptModal } from "./modals";
import type { NodeHandles } from "./node-handles";
import { promptEditEdgeLabel } from "./structured-ops";

interface SelectionHost {
  readonly root: HTMLElement;
  readonly canvas: Canvas;
  readonly plugin: Pick<CanvasFreeformHost, "app" | "hasSpatialAtlas" | "revealInSpatialAtlas" | "hasNotestrand" | "openNotestrandCapture">;
  enterDraw(node: CanvasNode): Promise<void>;
  onNodeActivate(node: CanvasNode): void;
  createConnectedNote?(node: CanvasNode): void;
  promoteTextCard?(node: CanvasNode): void;
  addGroup(): void;
}

export class SelectionBar {
  private readonly selBar: HTMLElement;
  private selKey = "";
  private popover: Popover | null = null;
  private labelPrompt: TextPromptModal | null = null;

  constructor(private readonly host: SelectionHost, private readonly handles: NodeHandles) {
    this.selBar = host.root.createDiv({ cls: "cp-selbar" });
  }

  closePopover(): boolean {
    if (!this.popover) return false;
    this.popover.close();
    return true;
  }

  sync(interacting: boolean, toolbar: HTMLElement): void {
    const c = this.host.canvas;
    if (c.selection.size === 0 && !this.handles.isDragging) {
      if (this.selKey !== "") {
        this.selKey = "";
        this.popover?.close();
        this.handles.rebuild(undefined);
      }
      this.selBar.removeClass("is-visible");
      this.handles.setVisible(false);
      return;
    }
    let editing = false;
    let dragging = false;
    for (const n of c.nodes.values()) {
      if (n.isEditing) { editing = true; break; }
      if (n.nodeEl.hasClass("is-dragging")) dragging = true;
    }
    const hidden = c.selection.size === 0 || (interacting && !this.handles.isDragging) || dragging || editing || c.readonly;
    const key = this.selectionKey();
    if (key !== this.selKey) {
      this.selKey = key;
      this.popover?.close();
      if (key) this.buildSelectionBar();
      const nodes = selectedNodes(c);
      this.handles.rebuild(c.selection.size === 1 ? nodes[0] : undefined);
    }
    this.selBar.toggleClass("is-visible", !hidden && !this.handles.isDragging);
    this.handles.setVisible(!hidden || this.handles.isDragging);
    if (hidden && !this.handles.isDragging) return;
    const box = selectionBBox(c);
    if (!box) return;
    const root = this.host.root.getBoundingClientRect();
    const tl = toScreen(c, { x: box.minX, y: box.minY });
    const br = toScreen(c, { x: box.maxX, y: box.maxY });
    const L = tl.x - root.left;
    const T = tl.y - root.top;
    const R = br.x - root.left;
    const B = br.y - root.top;
    const off = this.handles.clearance;
    const bw = this.selBar.offsetWidth;
    const bh = this.selBar.offsetHeight;
    const toolbarTop = toolbar.offsetTop || root.height;
    let top = T - off - bh;
    if (top < 8) top = B + off;
    if (top + bh > toolbarTop - 8) top = Math.max(8, Math.min(toolbarTop - 8 - bh, T + 8));
    const left = Math.max(8, Math.min(root.width - bw - 8, (L + R) / 2 - bw / 2));
    this.selBar.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    this.handles.position(L, T, R, B);
    this.popover?.position();
  }

  private selectionKey(): string {
    const c = this.host.canvas;
    if (!c.selection.size) return "";
    const parts = [...c.selection].map((e) =>
      isEdge(e)
        ? `e:${e.id}:${e.color}:${typeof e.unknownData?.cpPath === "string" ? e.unknownData.cpPath : ""}:${e.from.end}${e.to.end}`
        : `n:${e.id}:${nodeType(e)}:${e.color}:${isLocked(e)}:${typeof e.unknownData?.cpShape === "string" ? e.unknownData.cpShape : ""}`,
    );
    return parts.sort().join("|");
  }

  private openPopover(anchor: HTMLElement, build: (el: HTMLElement, close: () => void) => void, cls = ""): void {
    const same = this.popover && anchor.hasClass("is-active");
    this.popover?.close();
    if (same) return;
    this.popover = new Popover(this.host.root, anchor, build, () => (this.popover = null), cls);
  }

  private openColorPicker(anchor: HTMLElement, apply: (c: string) => void): void {
    this.openPopover(anchor, (el, close) => {
      const none = el.createEl("button", { cls: "cp-swatch cp-swatch-none" });
      none.setAttr("aria-label", t("noColor"));
      none.addEventListener("click", () => (apply(""), close()));
      for (const [id, hex] of Object.entries(CANVAS_PRESET_COLORS)) {
        const b = el.createEl("button", { cls: "cp-swatch" });
        b.style.setProperty("--cp-swatch", hex);
        b.setAttr("aria-label", hex);
        b.addEventListener("click", () => (apply(id), close()));
      }
      const custom = el.createEl("input", { type: "color", cls: "cp-swatch-custom" });
      custom.setAttr("aria-label", t("color"));
      custom.addEventListener("change", () => (apply(custom.value), close()));
    }, "cp-color-popover");
  }

  openShapePicker(anchor: HTMLElement, pick: (k: ShapeKind | null) => void, allowNone = false): void {
    this.openPopover(anchor, (el, close) => {
      if (allowNone) iconButton(el, { icon: "rectangle-horizontal", label: t("plainCard"), cls: "cp-shape-none", onClick: () => (pick(null), close()) });
      for (const k of SHAPES) iconButton(el, { icon: SHAPE_ICONS[k], label: k, onClick: () => (pick(k), close()) });
    }, "cp-shape-popover");
  }

  private buildSelectionBar(): void {
    const bar = this.selBar;
    bar.empty();
    const c = this.host.canvas;
    const nodes = selectedNodes(c);
    const edges = selectedEdges(c);
    const save = () => {
      syncDecorations(c);
      c.requestSave();
      this.selKey = "";
    };
    const colorButton = (current: string) => {
      const b = iconButton(bar, {
        icon: "palette", label: t("color"),
        onClick: (_, el) => this.openColorPicker(el, (col) => {
          for (const n of nodes) n.setColor(col);
          for (const e of edges) e.setColor(col);
          save();
        }),
      });
      if (current) b.style.setProperty("--cp-current", resolveCanvasColor(current, current));
      b.toggleClass("has-color", !!current);
    };
    if (nodes.length) {
      colorButton(nodes[0].color);
      const texts = nodes.filter((n) => nodeType(n) === "text");
      if (texts.length === nodes.length) {
        iconButton(bar, {
          icon: "shapes", label: t("shape"),
          onClick: (_, el) => this.openShapePicker(el, (k) => {
            for (const n of texts) {
              setExtra(n, "cpShape", k ?? undefined);
              if (k) setExtra(n, "cpSticky", undefined);
            }
            save();
          }, true),
        });
      }
      if (nodes.length === 1) {
        const n = nodes[0];
        if (n.unknownData?.cpDrawing && isSvgFile(n.file)) iconButton(bar, { icon: "pencil-line", label: t("editDrawing"), onClick: () => void this.host.enterDraw(n) });
        else if (nodeType(n) === "text" || (nodeType(n) === "file" && n.file?.extension === "md"))
          iconButton(bar, { icon: "pencil", label: t("edit"), onClick: () => this.host.onNodeActivate(n) });
        if (n.file) {
          iconButton(bar, { icon: "external-link", label: t("open"), onClick: () => void this.host.plugin.app.workspace.getLeaf("tab").openFile(n.file!) });
          if (this.host.plugin.hasSpatialAtlas() && (n.file.extension === "md" || n.file.extension === "canvas")) {
            const targetPath = n.file.path;
            iconButton(bar, { icon: "map-pin", label: t("locateInAtlas"), onClick: () => void this.host.plugin.revealInSpatialAtlas(targetPath) });
          }
          if (this.host.plugin.hasNotestrand() && (n.file.extension === "md" || n.file.extension === "canvas")) {
            const targetPath = n.file.path;
            iconButton(bar, {
              icon: "notebook-pen",
              label: t("captureInNotestrand"),
              onClick: () => void this.host.plugin.openNotestrandCapture({ referencePath: targetPath }),
            });
          }
        } else if (nodeType(n) === "text" && this.host.plugin.hasNotestrand()) {
          const snippet = (n.text ?? "").trim().split(/\r?\n/)[0]?.slice(0, 80) ?? "";
          iconButton(bar, {
            icon: "notebook-pen",
            label: t("captureInNotestrand"),
            onClick: () => void this.host.plugin.openNotestrandCapture({ initialText: snippet ? `> ${snippet}\n\n` : "" }),
          });
        }
        if (nodeType(n) === "link") iconButton(bar, { icon: "external-link", label: t("open"), onClick: () => window.open(n.url) });
        if (!isGroup(n) && this.host.createConnectedNote) {
          iconButton(bar, { icon: "file-plus-2", label: t("createLinkedNote"), onClick: () => this.host.createConnectedNote?.(n) });
        }
        if (nodeType(n) === "text" && this.host.promoteTextCard) {
          iconButton(bar, { icon: "file-up", label: t("promoteToNote"), onClick: () => this.host.promoteTextCard?.(n) });
        }
      }
      if (!(nodes.length === 1 && isGroup(nodes[0]))) iconButton(bar, { icon: "frame", label: t("group"), onClick: () => this.host.addGroup() });
      divider(bar);
      iconButton(bar, { icon: "copy-plus", label: t("duplicate"), onClick: () => duplicateSelection(c) });
      const locked = nodes.every(isLocked);
      iconButton(bar, {
        icon: locked ? "lock" : "lock-open", label: locked ? t("unlock") : t("lock"), cls: locked ? "is-active" : "",
        onClick: () => {
          for (const n of nodes) setExtra(n, "cpLocked", !locked);
          save();
        },
      });
      iconButton(bar, { icon: "layers", label: t("align"), onClick: (_, el) => this.openArrange(el, nodes) });
    } else if (edges.length) {
      colorButton(edges[0].color);
      const style = (edges[0].unknownData?.cpPath as EdgePathStyle | undefined) ?? "curve";
      const styleIcon: Record<EdgePathStyle, string> = { curve: "spline", straight: "minus", elbow: "corner-down-right" };
      const styleLabel: Record<EdgePathStyle, I18nKey> = { curve: "curve", straight: "straight", elbow: "elbow" };
      iconButton(bar, {
        icon: styleIcon[style], label: t("lineStyle"),
        onClick: (_, el) => this.openPopover(el, (p, close) => {
          for (const s of ["curve", "straight", "elbow"] as EdgePathStyle[]) {
            const b = iconButton(p, {
              icon: styleIcon[s], label: t(styleLabel[s]),
              onClick: () => {
                for (const e of edges) {
                  setExtra(e, "cpPath", s === "curve" ? undefined : s);
                  e.render();
                }
                save();
                close();
              },
            });
            b.toggleClass("is-active", s === style);
          }
        }),
      });
      const ends = `${edges[0].from.end}-${edges[0].to.end}`;
      const arrowIcon = ends === "none-none" ? "minus" : ends === "arrow-arrow" ? "move-horizontal" : "move-right";
      iconButton(bar, {
        icon: arrowIcon, label: t("arrows"),
        onClick: (_, el) => this.openPopover(el, (p, close) => {
          const opts: [string, string, "none" | "arrow", "none" | "arrow"][] = [
            ["minus", t("arrowNone"), "none", "none"],
            ["move-right", t("arrowEnd"), "none", "arrow"],
            ["move-horizontal", t("arrowBoth"), "arrow", "arrow"],
          ];
          for (const [ic, label, f, to] of opts) {
            const b = iconButton(p, {
              icon: ic, label,
              onClick: () => {
                for (const e of edges) {
                  e.from.end = f;
                  e.to.end = to;
                  e.render();
                }
                save();
                close();
              },
            });
            b.toggleClass("is-active", ic === arrowIcon);
          }
        }),
      });
      if (edges.length === 1) {
        const e = edges[0];
        iconButton(bar, {
          icon: "text-cursor-input", label: t("label"),
          onClick: () => {
            this.labelPrompt?.close();
            this.labelPrompt = promptEditEdgeLabel(this.host.plugin.app, c, e, save);
          },
        });
      }
    }
    divider(bar);
    iconButton(bar, { icon: "trash-2", label: t("delete"), cls: "mod-warning", onClick: () => c.deleteSelection() });
  }

  private openArrange(anchor: HTMLElement, nodes: CanvasNode[]): void {
    const apply = (positions: Map<string, Point>) => {
      for (const n of nodes) {
        const p = positions.get(n.id);
        if (p && !isLocked(n)) n.moveTo(p);
      }
      this.host.canvas.requestSave();
      this.popover?.close();
    };
    const rects = () => nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, width: n.width, height: n.height }));
    this.openPopover(anchor, (el, close) => {
      iconButton(el, { icon: "bring-to-front", label: t("front"), onClick: () => (bringToFront(this.host.canvas, nodes), close()) });
      iconButton(el, { icon: "send-to-back", label: t("back"), onClick: () => (sendToBack(this.host.canvas, nodes), close()) });
      if (nodes.length < 2) return;
      divider(el);
      const items: [string, string, AlignKind][] = [
        ["align-start-vertical", t("alignLeft"), "left"],
        ["align-center-vertical", t("alignHCenter"), "hcenter"],
        ["align-end-vertical", t("alignRight"), "right"],
        ["align-start-horizontal", t("alignTop"), "top"],
        ["align-center-horizontal", t("alignVCenter"), "vcenter"],
        ["align-end-horizontal", t("alignBottom"), "bottom"],
      ];
      for (const [ic, label, kind] of items) iconButton(el, { icon: ic, label, onClick: () => apply(alignRects(rects(), kind)) });
      if (nodes.length >= 3) {
        divider(el);
        iconButton(el, { icon: "align-horizontal-distribute-center", label: t("distributeH"), onClick: () => apply(distributeRects(rects(), "h")) });
        iconButton(el, { icon: "align-vertical-distribute-center", label: t("distributeV"), onClick: () => apply(distributeRects(rects(), "v")) });
      }
      divider(el);
      const layoutRects = () => nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, width: n.width, height: n.height, label: n.file?.basename ?? n.text?.slice(0, 24) ?? n.label }));
      const edgeRefs = () => canvasDirectedEdges(this.host.canvas);
      iconButton(el, { icon: "git-fork", label: t("arrangeTree"), onClick: () => apply(arrangeCanvasRectsTree(layoutRects(), edgeRefs())) });
      iconButton(el, { icon: "list-ordered", label: t("arrangeColumn"), onClick: () => apply(arrangeCanvasRectsColumn(layoutRects())) });
    }, "cp-align-popover");
  }

  destroy(): void {
    this.closePopover();
    this.labelPrompt?.close();
    this.labelPrompt = null;
    this.selBar.empty();
    this.selBar.remove();
  }
}
