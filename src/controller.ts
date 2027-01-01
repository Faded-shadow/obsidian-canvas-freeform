import { createLifecycleScope } from "./core/lifecycle-scope";
import { App, Notice } from "obsidian";
import type { WheelNavigationMode } from "@spatial-atlas/engine";
import { animateView, dragSet, isLocked, selectedNodes, MAX_SCALE, MIN_SCALE } from "./canvas-api";
import { Canvas, CanvasEdge, CanvasNode, CanvasView, nodeType } from "./canvas-types";
import { Guide, Point, clamp } from "./core/geometry";
import { resolveEffectiveToolMode, type ToolMode } from "./core/gesture-policy";
import { parseMarkdownOutline } from "./core/mindmap-flow";
import type { Scene } from "./core/scenes";
import type { ShapeKind } from "./core/shapes";
import { clearDecorations, syncDecorations } from "./decorations";
import { t } from "./i18n";
import type { CanvasFreeformHost } from "./plugin-contract";
import { AtlasBreadcrumb } from "./ui/atlas-breadcrumb";
import { CanvasFeedback } from "./ui/canvas-feedback";
import { targetElement } from "./ui/dom";
import { DrawMode, isSvgFile, type DrawControllerHost } from "./ui/draw-mode";
import { Gestures, type GestureHost } from "./ui/gestures";
import { MainToolbar, type InsertActionKind } from "./ui/main-toolbar";
import { NodeCreator } from "./ui/node-creator";
import { NodeHandles } from "./ui/node-handles";
import { SceneBar } from "./ui/scene-bar";
import { SearchBar } from "./ui/search-bar";
import { SelectionBar } from "./ui/selection-bar";
import {
  arrangeSelectionOrSubtreeTree, copySelectionSubtreeOutline, growChildFromSelection, growSiblingFromSelection,
  pasteMarkdownOutlineToCanvas, promoteTextCardToNote, promptCreateConnectedNote, promptEditEdgeLabel,
} from "./ui/structured-ops";
import { SummaryCardManager } from "./ui/summary-cards";

const TOUCH_EVENTS = ["touchstart", "touchmove"] as const;

/** Per-canvas-view coordinator wiring overlay modules, authoritative tool state, and the frame loop. */
export class Controller implements GestureHost, DrawControllerHost {
  readonly app: App;
  readonly canvas: Canvas;
  readonly root: HTMLElement;
  readonly gestures: Gestures;
  private readonly feedback: CanvasFeedback;
  private readonly handles: NodeHandles;
  private readonly creator: NodeCreator;
  private readonly selectionBar: SelectionBar;
  private readonly searchBar: SearchBar;
  private readonly breadcrumb: AtlasBreadcrumb;
  private readonly summaryCards: SummaryCardManager;
  private readonly sceneBar: SceneBar;
  private readonly mainToolbar: MainToolbar;
  readonly scope = createLifecycleScope();
  private drawLoad = false;
  private draw: DrawMode | null = null;
  private committingDraw = false;
  private currentTool: ToolMode = "hand";
  private manualTool: ToolMode | null = null;
  private isLayoutLocked = false;
  private interacting = false;
  private panning = false;
  private wheelNavigating = false;
  private spacePan = false;
  private xCutHeld = false;
  private frame = 0;
  private tick = 0;

  constructor(readonly plugin: CanvasFreeformHost<Canvas>, readonly view: CanvasView) {
    this.app = plugin.app; this.canvas = view.canvas;
    view.contentEl.addClass("cp-enabled");
    this.root = view.contentEl.createDiv({ cls: "cp-root" });
    this.feedback = new CanvasFeedback(this.root, this.canvas);
    this.creator = new NodeCreator(this.app, this.canvas, view, this.root, this.scope);
    this.handles = new NodeHandles(this.root, this.canvas, this.feedback.svg, (n) => this.creator.afterCreate(n, true), () => this.gestures.suppressClicks());
    this.selectionBar = new SelectionBar(this, this.handles);
    this.searchBar = new SearchBar(this.root, this.canvas);
    this.breadcrumb = new AtlasBreadcrumb(this.root, plugin, view);
    this.summaryCards = new SummaryCardManager(plugin, this.canvas, this.root, this.scope);
    this.sceneBar = new SceneBar(this.root, plugin, view);
    const isDrawing = () => !!this.draw;
    this.mainToolbar = new MainToolbar({
      app: this.app, root: this.root, canvas: this.canvas, view: this.view, plugin: this.plugin,
      get isDrawing() { return isDrawing(); },
      tool: () => this.tool(), layoutLocked: () => this.isLayoutLocked,
      toggleLayoutLock: () => this.toggleLayoutLock(), toggleTool: () => this.toggleTool(),
      addSticky: () => this.addSticky(), openShapePicker: (el, cb) => this.selectionBar.openShapePicker(el, cb),
      addShape: (kind) => this.addShape(kind), enterDraw: () => this.enterDraw(),
      toggleScenes: () => this.sceneBar.toggle(), isScenesOpen: () => this.sceneBar.isVisible,
      toggleSearch: () => this.toggleSearch(), isSearchOpen: () => this.searchBar.isOpen,
      closePopovers: () => { this.selectionBar.closePopover(); this.summaryCards.closePopover(); },
      onInsertAction: (kind: InsertActionKind) => this.creator.handleInsert(kind),
    });
    this.gestures = new Gestures(this);
    this.root.win.addEventListener("paste", this.onPasteOutline);
    for (const el of [this.canvas.wrapperEl, this.root]) {
      for (const type of TOUCH_EVENTS) el.addEventListener(type, this.stopTouch, { passive: true });
    }
    this.applyGrid(); this.syncToolClasses();
    syncDecorations(this.canvas); this.summaryCards.sync(); this.plugin.ensureEdgePatch(this.canvas);
    this.scope.onDispose(() => this.cleanup());
    const loop = () => {
      if (!this.scope.isAlive()) return;
      this.frame = this.root.win.requestAnimationFrame(loop);
      try { this.update(); } catch (e) { console.error("canvas-freeform", e); }
    };
    this.frame = this.root.win.requestAnimationFrame(loop);
  }

  private readonly stopTouch = (ev: TouchEvent): void => { ev.stopPropagation(); };

  destroy(): void {
    this.scope.dispose();
  }

  private cleanup(): void {
    this.root.win.removeEventListener("paste", this.onPasteOutline);
    for (const el of [this.canvas.wrapperEl, this.root]) {
      for (const type of TOUCH_EVENTS) el.removeEventListener(type, this.stopTouch);
    }
    this.root.win.cancelAnimationFrame(this.frame);
    for (const m of [this.gestures, this.mainToolbar, this.searchBar, this.breadcrumb, this.sceneBar, this.selectionBar, this.handles, this.feedback]) {
      m?.destroy();
    }
    clearDecorations(this.canvas);
    this.root.remove();
    this.view.contentEl.removeClass("cp-enabled", "cp-tool-hand", "cp-tool-select", "cp-layout-locked", "cp-space-pan", "cp-is-panning");
    this.canvas.wrapperEl.removeClass("cp-no-grid", "cp-cut-mode");
  }

  tool(): ToolMode {
    return resolveEffectiveToolMode({
      configuredToolMode: this.currentTool, manualOverride: this.manualTool, wheelMode: this.plugin.settings.wheelMode,
      detectedDevice: this.gestures?.detectedDevice ?? "unknown", trackpadAutoSelect: this.plugin.settings.trackpadAutoSelect ?? true,
    });
  }

  setTool(tool: ToolMode): void { this.manualTool = tool; this.currentTool = tool; this.syncToolClasses(); }
  toggleTool(): void { this.setTool(this.tool() === "hand" ? "select" : "hand"); }
  layoutLocked(): boolean { return this.isLayoutLocked; }
  handlesMouse(): boolean { return this.plugin.settings.mouseGestures; }
  doubleClickBoxSelect(): boolean { return this.plugin.settings.doubleClickBoxSelect; }
  middleClickPan(): boolean { return this.plugin.settings.middleClickPan; }
  rightClickPan(): boolean { return this.plugin.settings.rightClickPan; }
  wheelMode(): WheelNavigationMode { return this.plugin.settings.wheelMode; }
  trackpadPanGain(): number { return this.plugin.settings.trackpadPanGain ?? 0.85; }
  trackpadFeelPreset() { return this.plugin.settings.trackpadFeelPreset; }
  onDetectedDeviceChange(): void { this.syncToolClasses(); }
  onZoomDetent100(): void { this.feedback.flashDetent100(); }
  setInteracting(on: boolean): void { this.interacting = on; }
  setPanning(on: boolean): void { if (this.panning !== on) { this.panning = on; this.syncToolClasses(); } }
  setWheelNavigating(on: boolean): void { this.wheelNavigating = on; }
  isSpacePan(): boolean { return this.spacePan; }
  setSpacePan(on: boolean): void { if (this.spacePan !== on) { this.spacePan = on; this.syncToolClasses(); } }
  isXCutHeld(): boolean { return this.xCutHeld; }
  setXCutHeld(on: boolean): void {
    const next = on && !this.canvas.readonly && !this.isLayoutLocked;
    if (this.xCutHeld !== next) { this.xCutHeld = next; this.syncToolClasses(); }
  }
  toggleLayoutLock(): void {
    this.isLayoutLocked = !this.isLayoutLocked;
    if (this.isLayoutLocked) this.xCutHeld = false;
    this.syncToolClasses();
  }
  syncToolClasses(): void {
    const effectiveHand = this.tool() === "hand" || this.spacePan || this.isLayoutLocked;
    this.view.contentEl.toggleClass("cp-tool-hand", effectiveHand);
    this.view.contentEl.toggleClass("cp-tool-select", !effectiveHand);
    this.view.contentEl.toggleClass("cp-layout-locked", this.isLayoutLocked);
    this.view.contentEl.toggleClass("cp-space-pan", this.spacePan);
    this.view.contentEl.toggleClass("cp-is-panning", this.panning);
    this.canvas.wrapperEl.toggleClass("cp-cut-mode", this.xCutHeld && !this.isLayoutLocked && !this.canvas.readonly);
  }
  applyGrid(): void { this.canvas.wrapperEl.toggleClass("cp-no-grid", !this.plugin.settings.showGrid); }
  onReturnToAtlas(): boolean {
    if (!this.view.file || !this.plugin.hasSpatialAtlas()) return false;
    void this.plugin.revealInSpatialAtlas(this.view.file.path);
    return true;
  }
  onZoomToFit(): void { this.canvas.zoomToFit(); }
  onZoomToSelection(): void { if (this.canvas.selection.size) this.canvas.zoomToSelection(); else this.canvas.zoomToFit(); }
  onZoom100(): void { animateView(this.canvas, this.canvas.x, this.canvas.y, 0); }
  onStepZoom(factor: number): void { animateView(this.canvas, this.canvas.x, this.canvas.y, Math.log2(clamp(this.canvas.scale * factor, MIN_SCALE, MAX_SCALE))); }
  onNudgeSelection(dx: number, dy: number): void {
    const nodes = dragSet(this.canvas, selectedNodes(this.canvas));
    if (!nodes.length) return;
    for (const n of nodes) n.moveTo({ x: n.x + dx, y: n.y + dy });
    this.canvas.requestSave();
  }
  onOpenSearch(): void { this.toggleSearch(true); }
  onEscape(): boolean {
    if (this.searchBar.isOpen) { this.toggleSearch(false); return true; }
    if (this.summaryCards.closePopover() || this.selectionBar.closePopover()) return true;
    if (this.canvas.selection.size > 0) { this.canvas.deselectAll(); return true; }
    return false;
  }
  showGuides(guides: Guide[], snappedPulse = false): void { this.feedback.showGuides(guides, snappedPulse); }
  showMarquee(box: { left: number; top: number; width: number; height: number } | null): void { this.feedback.showMarquee(box); }
  showCutTrail(trail: Point[], cutEdgeIds: ReadonlySet<string>): void { this.feedback.showCutTrail(trail, cutEdgeIds); }
  onDismissFocus(): void {
    this.selectionBar.closePopover();
    for (const n of this.canvas.nodes.values()) if (n.isEditing) n.blur();
  }
  onBackgroundTap(): void { this.onDismissFocus(); this.canvas.deselectAll(); }
  onBackgroundDoubleTap(pos: Point): void { this.creator.addTextAt(pos); }
  onNodeActivate(node: CanvasNode): void {
    const type = nodeType(node);
    if (node.unknownData?.cpDrawing && isSvgFile(node.file)) return void this.enterDraw(node);
    if (type === "link" && node.url) return void window.open(node.url);
    if (type === "file" && node.file && node.file.extension !== "md") return void this.app.workspace.getLeaf("tab").openFile(node.file);
    if (!isLocked(node) && !this.canvas.readonly) this.editSoon(node);
  }
  editSoon(node: CanvasNode): void { this.creator.editSoon(node); }
  onEdgeActivate(edge: CanvasEdge): void { promptEditEdgeLabel(this.app, this.canvas, edge, undefined, this.scope); }
  onGrowChild(): void { growChildFromSelection(this.canvas, this.handles); }
  onGrowSibling(): void { growSiblingFromSelection(this.canvas, this.handles); }
  onQuickTreeArrange(): void { arrangeSelectionOrSubtreeTree(this.canvas); }
  onCopyOutline(): void { void copySelectionSubtreeOutline(this.canvas, this.scope); }
  onPromoteToNote(): void {
    const nodes = selectedNodes(this.canvas);
    if (nodes.length === 1 && nodeType(nodes[0]) === "text") this.promoteTextCard(nodes[0]);
  }
  promoteTextCard(node: CanvasNode): void {
    void promoteTextCardToNote(this.app, this.canvas, this.view.file?.path ?? "", node, this.scope);
  }
  createConnectedNote(from: CanvasNode): void {
    promptCreateConnectedNote(this.app, this.canvas, this.view.file?.path ?? "", from,
      (n) => this.creator.afterCreate(n, false), this.scope);
  }
  toggleToolbar(): void { this.mainToolbar.toggle(); }
  addSticky(): void { this.creator.addSticky(); }
  addShape(kind: ShapeKind): void { this.creator.addShape(kind); }
  addGroup(): void { this.creator.addGroup(); }
  private toggleSearch(force?: boolean): void { this.searchBar.toggleSearch(force); }
  get showScenes(): boolean { return this.sceneBar.isVisible; }
  set showScenes(visible: boolean) { this.sceneBar.toggle(visible); }
  addScene(): void { this.sceneBar.addScene(); }
  goScene(scene: Scene): void { this.sceneBar.goScene(scene); }
  stepScene(dir: 1 | -1): void { this.sceneBar.stepScene(dir); }
  refreshSummaryCards(filePath?: string): void { this.summaryCards.bumpMetadataVersion(filePath); this.summaryCards.sync(); }
  scheduleSummaryCards(...paths: string[]): void { this.summaryCards.scheduleRefresh(...paths); }
  syncAtlasAvailability(): void { this.breadcrumb.sync(this.searchBar.isOpen); }

  async enterDraw(node?: CanvasNode): Promise<void> {
    if (!this.scope.isAlive() || this.drawLoad || this.draw || this.canvas.readonly) return;
    if (node && !isSvgFile(node.file)) return;
    this.selectionBar.closePopover();
    const draw = new DrawMode(this, this.scope);
    if (node?.file) {
      const token = this.scope.token();
      this.drawLoad = true;
      try {
        if (!(await draw.load(node, node.file)) || !this.scope.isCurrent(token)) { draw.destroy(); return; }
      } catch (err) {
        draw.destroy();
        if (!this.scope.isCurrent(token)) return;
        console.error("Canvas Freeform: failed to load drawing", err);
        new Notice(t("drawLoadFailed")); return;
      } finally {
        this.drawLoad = false;
      }
    }
    this.canvas.deselectAll(); this.draw = draw; this.root.addClass("is-drawing");
  }

  async exitDraw(commit: boolean): Promise<void> {
    const draw = this.draw;
    if (!this.scope.isAlive() || !draw || this.committingDraw) return;
    if (commit) {
      this.committingDraw = true;
      try { await draw.commit(); } catch (err) {
        if (!this.scope.isAlive()) return;
        console.error("Canvas Freeform: failed to commit drawing", err);
        new Notice(t("drawSaveFailed")); return;
      } finally { this.committingDraw = false; }
    }
    if (!this.scope.isAlive()) return;
    this.draw = null; this.root.removeClass("is-drawing"); draw.destroy();
  }

  get isDrawing(): boolean { return !!this.draw; }

  private readonly onPasteOutline = (ev: ClipboardEvent): void => {
    if (this.canvas.readonly || this.isLayoutLocked || !this.canvas.wrapperEl.closest(".workspace-leaf.mod-active")) return;
    const target = targetElement(ev.target);
    if (target?.closest("input, textarea, select, [contenteditable=true]")) return;
    if ([...this.canvas.nodes.values()].some((n) => n.isEditing)) return;
    const items = parseMarkdownOutline(ev.clipboardData?.getData("text/plain") ?? "");
    if (!items.length) return;
    ev.preventDefault();
    ev.stopPropagation();
    pasteMarkdownOutlineToCanvas(this.canvas, items, { x: this.canvas.x, y: this.canvas.y });
  };

  private update(): void {
    if (this.root.doc.visibilityState === "hidden" || !this.canvas.wrapperEl.offsetParent) return;
    const c = this.canvas;
    this.feedback.syncScale(c.scale);
    if (this.draw) { this.draw.sync(); return; }
    if (this.wheelNavigating) {
      if (c.selection.size > 0) this.selectionBar.sync(true, this.mainToolbar.el);
      return;
    }
    if (!this.interacting && !this.panning && ++this.tick % 30 === 0) {
      syncDecorations(c);
      this.summaryCards.sync();
      this.plugin.ensureEdgePatch(c);
    }
    if (this.mainToolbar.syncState()) {
      this.breadcrumb.sync(this.searchBar.isOpen);
      this.sceneBar.syncLabel();
    }
    this.selectionBar.sync((c.selection.size > 0 || this.handles.isDragging) && this.interacting, this.mainToolbar.el);
  }
}
