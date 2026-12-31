import { createLifecycleScope, type LifecycleScope } from "../core/lifecycle-scope";
import { App, Notice, TFile } from "obsidian";
import { freeSpot, selectedNodes, selectionBBox, setExtra, setSelection } from "../canvas-api";
import type { Canvas, CanvasNode, CanvasView } from "../canvas-types";
import type { Point } from "../core/geometry";
import type { ShapeKind } from "../core/shapes";
import { syncDecorations } from "../decorations";
import { t } from "../i18n";
import type { InsertActionKind } from "./main-toolbar";
import { FilePickModal, MEDIA_EXTENSIONS, TextPromptModal } from "./modals";

/**
 * Encapsulates Canvas node creation workflows (sticky notes, shapes, text cards,
 * vault notes/media, device attachment import, web links, groups) and the
 * double-`requestAnimationFrame` `editSoon` focus contract.
 */
export class NodeCreator {
  private editFrame: number | null = null;
  private readonly fileInput: HTMLInputElement;

  private readonly scope: LifecycleScope;

  constructor(
    private readonly app: App,
    private readonly canvas: Canvas,
    private readonly view: CanvasView,
    private readonly root: HTMLElement,
    parent?: LifecycleScope,
  ) {
    this.scope = createLifecycleScope(parent);
    this.fileInput = root.createEl("input", {
      type: "file",
      attr: { multiple: "", accept: "image/*,application/pdf,audio/*,video/*" },
    });
    this.fileInput.hide();
    this.fileInput.addEventListener("change", () => void this.importFromDevice());
    this.scope.onDispose(() => this.cleanup());
  }

  /**
   * Selects the node and starts editing after Obsidian has applied the selection change
   * (its frame update blurs nodes that start editing in the same tick).
   */
  editSoon(node: CanvasNode): void {
    if (!this.scope.isAlive()) return;
    const c = this.canvas;
    c.selectOnly(node);
    const win = this.root.win;
    if (this.editFrame !== null) win.cancelAnimationFrame(this.editFrame);
    this.editFrame = win.requestAnimationFrame(() => {
      if (!this.scope.isAlive()) return;
      this.editFrame = win.requestAnimationFrame(() => {
        this.editFrame = null;
        if (this.scope.isAlive() && c.nodes.has(node.id) && c.selection.has(node)) node.startEditing();
      });
    });
  }

  afterCreate(node: CanvasNode, edit: boolean): void {
    syncDecorations(this.canvas);
    this.canvas.requestSave();
    if (edit) this.editSoon(node);
    else this.canvas.selectOnly(node);
  }

  handleInsert(kind: InsertActionKind): void {
    switch (kind) {
      case "text": this.addText(); break;
      case "note": this.pickNote(); break;
      case "media": this.pickMedia(); break;
      case "device": this.fileInput.click(); break;
      case "link": this.addLink(); break;
      case "group": this.addGroup(); break;
    }
  }

  addSticky(): void {
    const size = { width: 220, height: 220 };
    const node = this.canvas.createTextNode({ pos: freeSpot(this.canvas, size.width, size.height), size, text: "", focus: false });
    node.setColor("3");
    setExtra(node, "cpSticky", true);
    this.afterCreate(node, true);
  }

  addShape(kind: ShapeKind): void {
    const square = kind === "ellipse" || kind === "star" || kind === "hexagon" || kind === "triangle" || kind === "diamond";
    const size = square ? { width: 180, height: 180 } : { width: 220, height: 140 };
    const node = this.canvas.createTextNode({ pos: freeSpot(this.canvas, size.width, size.height), size, text: "", focus: false });
    setExtra(node, "cpShape", kind);
    this.afterCreate(node, false);
  }

  addText(): void {
    const size = { width: 250, height: 60 };
    const node = this.canvas.createTextNode({ pos: freeSpot(this.canvas, size.width, size.height), size, text: "", focus: false });
    this.afterCreate(node, true);
  }

  addTextAt(centerPos: Point): void {
    if (this.canvas.readonly) return;
    const size = { width: 250, height: 60 };
    const node = this.canvas.createTextNode({
      pos: { x: centerPos.x - size.width / 2, y: centerPos.y - size.height / 2 },
      size,
      text: "",
      focus: false,
    });
    this.canvas.requestSave();
    this.editSoon(node);
  }

  addGroup(): void {
    const c = this.canvas;
    const nodes = selectedNodes(c);
    const b = nodes.length ? selectionBBox(c) : null;
    const pad = 30;
    const pos = b ? { x: b.minX - pad, y: b.minY - pad } : freeSpot(c, 400, 300);
    const size = b ? { width: b.maxX - b.minX + pad * 2, height: b.maxY - b.minY + pad * 2 } : { width: 400, height: 300 };
    const group = c.createGroupNode({ pos, size, label: "", focus: false });
    group.zIndex = Math.min(...[...c.nodes.values()].map((n) => n.zIndex)) - 1;
    group.renderZIndex();
    c.requestSave();
    c.selectOnly(group);
  }

  private placeFile(file: TFile, offset = 0): CanvasNode {
    const size = file.extension === "md" ? { width: 400, height: 400 } : { width: 400, height: 300 };
    const p = freeSpot(this.canvas, size.width, size.height);
    return this.canvas.createFileNode({ pos: { x: p.x + offset, y: p.y + offset }, size, file, focus: false });
  }

  private pickNote(): void {
    new FilePickModal(this.app, this.app.vault.getMarkdownFiles(), t("findNote"), (f) => this.scope.isAlive() && this.afterCreate(this.placeFile(f), false)).open();
  }

  private pickMedia(): void {
    const files = this.app.vault.getFiles().filter((f) => MEDIA_EXTENSIONS.has(f.extension.toLowerCase()));
    new FilePickModal(this.app, files, t("findMedia"), (f) => this.scope.isAlive() && this.afterCreate(this.placeFile(f), false)).open();
  }

  private async importFromDevice(): Promise<void> {
    if (!this.scope.isAlive()) return;
    const files = Array.from(this.fileInput.files ?? []);
    this.fileInput.value = "";
    if (!files.length) return;
    const created: CanvasNode[] = [];
    try {
      for (const [i, f] of files.entries()) {
        const path = await this.app.fileManager.getAvailablePathForAttachment(f.name, this.view.file?.path);
        if (!this.scope.isAlive()) return;
        const data = await f.arrayBuffer();
        if (!this.scope.isAlive()) return;
        const file = await this.app.vault.createBinary(path, data);
        if (!this.scope.isAlive()) return;
        created.push(this.placeFile(file, i * 30));
      }
    } catch (err) {
      if (!this.scope.isAlive()) return;
      console.error("Canvas Freeform: failed to import file from device", err);
      new Notice(t("importFailed"));
    } finally {
      if (this.scope.isAlive() && created.length) {
        this.canvas.requestSave();
        setSelection(this.canvas, created);
      }
    }
  }

  private addLink(): void {
    new TextPromptModal(this.app, t("link"), "", t("urlPlaceholder"), (url) => {
      if (!this.scope.isAlive() || !url) return;
      const size = { width: 400, height: 300 };
      const node = this.canvas.createLinkNode({ pos: freeSpot(this.canvas, size.width, size.height), size, url, focus: false });
      this.afterCreate(node, false);
    }, this.scope).open();
  }

  destroy(): void {
    this.scope.dispose();
  }

  private cleanup(): void {
    if (this.editFrame !== null) this.root.win.cancelAnimationFrame(this.editFrame);
    this.editFrame = null;
    this.fileInput.remove();
  }
}
