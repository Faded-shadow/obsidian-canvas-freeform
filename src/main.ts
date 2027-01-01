import type { CanvasData } from "obsidian/canvas";
import { addIcon, EventRef, Menu, normalizePath, Notice, Plugin, TAbstractFile, TFile, WorkspaceLeaf } from "obsidian";
import { animateView, ensureVaultFolder, MAX_SCALE, MIN_SCALE, uniqueNewFilePath, viewRect } from "./canvas-api";
import { Canvas, CanvasEdge, CanvasView } from "./canvas-types";
import { Controller } from "./controller";
import { appendCanvasPayload, assertCanvasPath, createEmptyCanvasDocument, hasNodePayload, mergeCanvasPatch,
  prepareCanvasPatch, parseExistingCanvasDocument, serializeCanvasDocument, type CanvasDocument, type RawCanvasPayload } from "./core/canvas-model";
import { DEFAULT_SETTINGS, type Settings, normalizePluginState, renameScenePath, deleteScenePath } from "./core/state-model";
import { resolveFrontmatterSummary, resolveSummarySettings } from "./core/summary-source";
import { createLifecycleScope } from "./core/lifecycle-scope";
import { clamp } from "./core/geometry";
import { type EdgeProto, patchEdgePrototype, syncDecorations } from "./decorations";
import { Scene, sceneZoom } from "./core/scenes";
import type { CanvasFreeformHost, CanvasFreeformPluginApi, CanvasViewportTarget, NotestrandQuickCaptureOptions } from "./plugin-contract";
import { CanvasFreeformSettingTab } from "./ui/settings-tab";
import { SummaryEditModal } from "./ui/summary-edit-modal";
import { hasSpatialAtlas, onSpatialAtlasProvidersChanged, revealInSpatialAtlas } from "./interop/spatial-atlas-bridge";
import { hasNotestrand, openNotestrandCapture } from "./interop/notestrand-bridge";
import { t } from "./i18n";

export default class CanvasFreeformPlugin extends Plugin implements CanvasFreeformHost<Canvas>, CanvasFreeformPluginApi {
  settings: Settings = { ...DEFAULT_SETTINGS };
  private scenes: Record<string, Scene[]> = {};
  private controllers = new Map<WorkspaceLeaf, Controller>();
  private navTimers = new Map<WorkspaceLeaf, number>();
  private unpatchEdges: (() => void) | null = null;
  private creatingCanvas = false;
  private returnToAtlasRegistered = false;
  private readonly scope = createLifecycleScope();

  async onload(): Promise<void> {
    this.scope.onDispose(() => {
      for (const timer of this.navTimers.values()) window.clearTimeout(timer);
      this.navTimers.clear();
    });
    const generation = this.scope.token();
    let data: unknown;
    try {
      data = (await this.loadData()) ?? {};
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (!this.scope.isCurrent(generation)) return;
    ({ settings: this.settings, scenes: this.scenes } = normalizePluginState(data));
    this.addSettingTab(new CanvasFreeformSettingTab(this.app, this));
    addIcon("canvas-freeform-create", '<rect x="12" y="12" width="56" height="56" rx="8" fill="none" stroke="currentColor" stroke-width="8"/><path d="M50 88h30a8 8 0 0 0 8-8V50M56 40H24m16-16v32" fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round"/>');
    this.addCommand({ id: "create-canvas", name: t("newCanvas"), icon: "canvas-freeform-create", callback: () => this.createCanvas() });
    this.addCommand({
      id: "toggle-toolbar", name: t("toggleToolbar"), icon: "panel-bottom",
      checkCallback: (checking) => {
        const ctl = this.activeController();
        if (!ctl || ctl.isDrawing) return false;
        if (!checking) ctl.toggleToolbar();
        return true;
      },
    });

    this.registerEvent(this.app.workspace.on("layout-change", () => this.attachAll()));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.attachAll()));
    this.registerEvent(this.app.workspace.on("file-open", () => this.attachAll()));
    this.registerEvent(onSpatialAtlasProvidersChanged(this.app, () => {
      this.ensureReturnToAtlasCommand();
      this.forEachController((c) => c.syncAtlasAvailability());
    }));
    this.registerEvent(this.app.vault.on("rename", (f: TAbstractFile, old: string) => {
      if (old in this.scenes) {
        this.scenes = renameScenePath(this.scenes, old, f.path);
        void this.persist();
      }
      if (f instanceof TFile && (f.extension === "md" || old.endsWith(".md"))) {
        this.forEachController((c) => c.scheduleSummaryCards(old, f.path));
      }
    }));
    this.registerEvent(this.app.vault.on("delete", (f: TAbstractFile) => {
      if (f.path in this.scenes) {
        this.scenes = deleteScenePath(this.scenes, f.path);
        void this.persist();
      }
      if (f instanceof TFile && f.extension === "md") {
        this.forEachController((c) => c.scheduleSummaryCards(f.path));
      }
    }));
    this.registerEvent(this.app.metadataCache.on("changed", (f: TFile) => {
      this.forEachController((c) => c.scheduleSummaryCards(f.path));
    }));
    this.registerEvent(this.app.metadataCache.on("resolved", () => {
      this.forEachController((c) => c.scheduleSummaryCards());
    }));
    this.registerCanvasNodeMenu();

    const withCtl = (fn: (c: Controller) => void) => (checking: boolean) => {
      const ctl = this.activeController();
      if (!ctl) return false;
      if (!checking) fn(ctl);
      return true;
    };
    this.addCommand({ id: "toggle-select-tool", name: `${t("select")} / ${t("hand")}`, checkCallback: withCtl((c) => c.toggleTool()) });
    this.addCommand({ id: "toggle-layout-lock", name: t("layoutLock"), checkCallback: withCtl((c) => c.toggleLayoutLock()) });
    this.app.workspace.onLayoutReady(() => {
      if (!this.scope.isCurrent(generation)) return;
      this.attachAll();
      this.ensureReturnToAtlasCommand();
    });
    this.addCommand({ id: "add-sticky", name: t("sticky"), checkCallback: withCtl((c) => c.addSticky()) });
    this.addCommand({ id: "draw", name: t("draw"), checkCallback: withCtl((c) => void c.enterDraw()) });
    this.addCommand({ id: "add-scene", name: t("addScene"), checkCallback: withCtl((c) => c.addScene()) });
    this.addCommand({ id: "next-scene", name: t("nextScene"), checkCallback: withCtl((c) => c.stepScene(1)) });
    this.addCommand({ id: "prev-scene", name: t("prevScene"), checkCallback: withCtl((c) => c.stepScene(-1)) });
    this.addCommand({ id: "group-selection", name: t("group"), checkCallback: withCtl((c) => c.addGroup()) });
    this.addCommand({
      id: "toggle-summary-card-mode",
      name: t("toggleSummaryCardMode"),
      callback: async () => {
        this.settings.summaryCardMode = !this.settings.summaryCardMode;
        await this.saveSettings();
        this.forEachController((c) => c.refreshSummaryCards());
      },
    });
  }

  onunload(): void {
    this.scope.dispose();
    this.returnToAtlasRegistered = false;
    for (const c of this.controllers.values()) c.destroy();
    this.controllers.clear();
    this.unpatchEdges?.();
    this.unpatchEdges = null;
  }

  private ensureReturnToAtlasCommand(): void {
    if (this.returnToAtlasRegistered || !this.hasSpatialAtlas()) return;
    this.returnToAtlasRegistered = true;
    this.addCommand({
      id: "return-to-atlas", name: t("openCanvasInAtlas"),
      checkCallback: (checking) => {
        const ctl = this.activeController();
        return ctl?.view.file ? (checking ? this.hasSpatialAtlas() : ctl.onReturnToAtlas()) : false;
      },
    });
  }

  private cancelLeafNavigation(leaf: WorkspaceLeaf): void {
    const timer = this.navTimers.get(leaf);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      this.navTimers.delete(leaf);
    }
  }

  private scheduleLeafNavigation(leaf: WorkspaceLeaf, delayMs: number, fn: () => void): void {
    this.cancelLeafNavigation(leaf);
    const id = window.setTimeout(() => {
      this.navTimers.delete(leaf);
      if (this.scope.isAlive() && this.controllers.has(leaf)) fn();
    }, delayMs);
    this.navTimers.set(leaf, id);
  }

  private registerCanvasNodeMenu(): void {
    const ws = this.app.workspace as unknown as {
      on(name: "canvas:node-menu", callback: (menu: Menu, node: unknown) => void): EventRef;
    };
    this.registerEvent(ws.on("canvas:node-menu", (menu, rawNode) => {
      const file = rawNode && typeof rawNode === "object" && "file" in rawNode
        ? (rawNode as { file?: unknown }).file
        : undefined;
      if (!(file instanceof TFile) || file.extension !== "md") return;
      const summarySettings = resolveSummarySettings(this.settings);
      if (summarySettings.summarySource !== "frontmatter") return;
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
      if (!resolveFrontmatterSummary(fm, summarySettings).editable) return;
      menu.addItem((item) =>
        item
          .setTitle(t("editSummary"))
          .setIcon("pencil")
          .onClick(() => {
            new SummaryEditModal(this.app, file, () => {
              this.forEachController((c) => c.refreshSummaryCards(file.path));
            }, this.scope, this.settings).open();
          }),
      );
    }));
  }

  async createCanvas(): Promise<void> {
    // Ignore repeated taps while creation/opening is still in flight.
    if (!this.scope.isAlive() || this.creatingCanvas) return;
    const generation = this.scope.token();
    this.creatingCanvas = true;
    try {
      const source = this.app.workspace.getActiveFile()?.path ?? "";
      const path = await uniqueNewFilePath(this.app, source, t("untitledCanvas"), "canvas");
      if (!this.scope.isAlive() || !assertCanvasPath(path)) return;
      const file = await this.app.vault.create(path, serializeCanvasDocument(createEmptyCanvasDocument()));
      if (!this.scope.isCurrent(generation)) return;
      await this.app.workspace.getLeaf("tab").openFile(file);
      if (this.scope.isCurrent(generation)) this.attachAll();
    } catch (error) {
      if (!this.scope.isAlive()) return;
      console.error("Canvas Freeform: failed to create/open canvas", error);
      new Notice(t("createCanvasFailed"));
    } finally {
      this.creatingCanvas = false;
    }
  }

  private attachAll(): void {
    const leaves = new Set(this.app.workspace.getLeavesOfType("canvas"));
    for (const [leaf, ctl] of this.controllers) {
      const view = leaf.view as CanvasView;
      if (!leaves.has(leaf) || view.canvas !== ctl.canvas) {
        this.cancelLeafNavigation(leaf);
        ctl.destroy();
        this.controllers.delete(leaf);
      }
    }
    for (const leaf of leaves) {
      const view = leaf.view as CanvasView;
      if (!view.canvas || this.controllers.has(leaf)) continue;
      const ctl = new Controller(this, view);
      this.controllers.set(leaf, ctl);
      this.ensureEdgePatch(view.canvas);
    }
  }

  activeController(): Controller | null {
    const leaf = this.app.workspace.getMostRecentLeaf();
    return (leaf && this.controllers.get(leaf)) ?? null;
  }

  forEachController(fn: (c: Controller) => void): void {
    this.controllers.forEach(fn);
  }

  /** Patches the shared edge prototype once an edge instance is available. */
  ensureEdgePatch(canvas: Canvas): void {
    if (this.unpatchEdges) return;
    const edge: CanvasEdge | undefined = canvas.edges.values().next().value;
    if (!edge) return;
    this.unpatchEdges = patchEdgePrototype(Object.getPrototypeOf(edge) as EdgeProto);
    for (const ctl of this.controllers.values()) for (const e of ctl.canvas.edges.values()) if (e.unknownData?.cpPath) e.render();
  }

  getScenes(path: string): Scene[] { return this.scenes[path] ?? []; }

  setScenes(path: string, list: Scene[]): void {
    if (list.length) this.scenes[path] = list;
    else this.scenes = deleteScenePath(this.scenes, path);
    void this.persist();
  }

  hasSpatialAtlas(): boolean { return hasSpatialAtlas(this.app); }
  revealInSpatialAtlas(path: string): Promise<boolean> { return revealInSpatialAtlas(this.app, path); }
  hasNotestrand(): boolean { return hasNotestrand(this.app); }
  openNotestrandCapture(options?: NotestrandQuickCaptureOptions): boolean { return openNotestrandCapture(this.app, options); }

  private async openOrRevealCanvasLeaf(file: TFile): Promise<WorkspaceLeaf> {
    const existing = this.app.workspace.getLeavesOfType("canvas").find((leaf) => {
      const view = leaf.view as CanvasView;
      return view.file?.path === file.path;
    });
    if (existing) {
      await this.app.workspace.revealLeaf(existing);
      this.attachAll();
      return existing;
    }
    const generation = this.scope.token();
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.openFile(file);
    if (this.scope.isCurrent(generation)) this.attachAll();
    return leaf;
  }

  /** Cross-plugin bridge: open a .canvas file and smoothly fly to a saved scene. */
  async openCanvasAtScene(canvasPath: string, sceneId: string): Promise<boolean> {
    if (!this.scope.isAlive() || !assertCanvasPath(canvasPath)) return false;
    const target = this.app.vault.getAbstractFileByPath(canvasPath);
    if (!(target instanceof TFile)) return false;
    const leaf = await this.openOrRevealCanvasLeaf(target);
    const ctl = this.controllers.get(leaf);
    if (!ctl) return false;
    const scene = this.getScenes(canvasPath).find((s) => s.id === sceneId);
    if (!scene) return false;
    this.scheduleLeafNavigation(leaf, 120, () => ctl.goScene(scene));
    return true;
  }

  /** Restore the canvas-space viewport from Spatial Atlas. */
  async openCanvasAtViewport(
    canvasPath: string,
    viewport: CanvasViewportTarget,
  ): Promise<boolean> {
    if (!this.scope.isAlive() || !assertCanvasPath(canvasPath)) return false;
    const target = this.app.vault.getAbstractFileByPath(canvasPath);
    if (!(target instanceof TFile)) return false;
    const leaf = await this.openOrRevealCanvasLeaf(target);
    const ctl = this.controllers.get(leaf);
    if (!ctl) return false;
    const apply = () => {
      const rect = viewRect(ctl.canvas);
      const rawZoom = viewport.width && viewport.height && rect.width > 0 && rect.height > 0
        ? sceneZoom({ id: "", name: "", x: viewport.x, y: viewport.y, zoom: viewport.zoom ?? 0, width: viewport.width, height: viewport.height }, rect.width, rect.height)
        : (viewport.zoom ?? 0);
      const clampedZoom = clamp(rawZoom, Math.log2(MIN_SCALE), Math.log2(MAX_SCALE));
      animateView(ctl.canvas, viewport.x, viewport.y, clampedZoom);
    };
    this.scheduleLeafNavigation(leaf, 110, apply);
    return true;
  }

  /**
   * Cross-plugin bridge: append nodes & edges into an existing or new .canvas file
   * (e.g. sending a Notestrand card or card chain to a local map) and focus them.
   */
  async appendNodesToCanvas(
    canvasPath: string,
    payload: RawCanvasPayload,
    options?: { focus?: boolean },
  ): Promise<boolean> {
    const focus = options?.focus ?? true;
    const generation = this.scope.token();
    const cleanPath = normalizePath(canvasPath);
    if (!this.scope.isAlive() || !assertCanvasPath(cleanPath) || !Array.isArray(payload.nodes) || !payload.nodes.some(hasNodePayload)) return false;
    const existing = this.app.vault.getAbstractFileByPath(cleanPath);
    let file: TFile;
    let merged!: ReturnType<typeof appendCanvasPayload>;
    const append = (doc: CanvasDocument) => {
      merged = appendCanvasPayload(doc, payload);
      return serializeCanvasDocument(merged.doc);
    };
    if (existing instanceof TFile) {
      file = existing;
      try {
        await this.app.vault.process(file, raw => append(parseExistingCanvasDocument(raw)));
      } catch (error) {
        if (error instanceof SyntaxError) return false;
        throw error;
      }
    } else {
      if (existing) return false;
      const slash = cleanPath.lastIndexOf("/");
      if (slash > 0) await ensureVaultFolder(this.app, cleanPath.slice(0, slash));
      if (!this.scope.isAlive()) return false;
      file = await this.app.vault.create(cleanPath, append(createEmptyCanvasDocument()));
    }

    if (!this.scope.isCurrent(generation)) return true;
    const openLeaf = this.app.workspace.getLeavesOfType("canvas").find((l) => (l.view as CanvasView).file?.path === file.path);
    if (openLeaf) {
      const view = openLeaf.view as CanvasView;
      this.importDocument(view.canvas, merged.doc);
      if (focus) await this.app.workspace.revealLeaf(openLeaf);
    } else {
      if (focus) await this.openOrRevealCanvasLeaf(file);
    }

    if (this.scope.isCurrent(generation) && focus && merged.bounds) {
      const b = merged.bounds;
      await this.openCanvasAtViewport(file.path, {
        x: (b.minX + b.maxX) / 2,
        y: (b.minY + b.maxY) / 2,
        width: Math.max(360, (b.maxX - b.minX) * 1.35),
        height: Math.max(260, (b.maxY - b.minY) * 1.35),
      });
    }
    return true;
  }

  private importDocument(canvas: Canvas, doc: CanvasDocument): void {
    canvas.importData(doc as unknown as CanvasData, true);
    syncDecorations(canvas);
    this.ensureEdgePatch(canvas);
  }

  /** Replace a live document without moving its viewport. */
  async applyCanvasPatch(canvasPath: string, nextRawJson: string): Promise<boolean> {
    const generation = this.scope.token();
    const cleanPath = normalizePath(canvasPath);
    if (!this.scope.isAlive() || !assertCanvasPath(cleanPath)) return false;
    let merged!: CanvasDocument;
    let view: CanvasView | undefined;
    try {
      const patch = prepareCanvasPatch(nextRawJson);
      const target = this.app.vault.getAbstractFileByPath(cleanPath);
      if (!(target instanceof TFile)) return false;
      await this.app.vault.process(target, raw => {
        view = this.app.workspace.getLeavesOfType("canvas")
          .map(leaf => leaf.view as CanvasView).find(v => v.file?.path === cleanPath);
        merged = mergeCanvasPatch(parseExistingCanvasDocument(raw), patch, view?.canvas);
        return serializeCanvasDocument(merged);
      });
    } catch (error) {
      if (error instanceof SyntaxError) return false;
      throw error;
    }
    if (this.scope.isCurrent(generation) && view?.file?.path === cleanPath &&
        this.app.workspace.getLeavesOfType("canvas").some(leaf => (leaf.view as CanvasView).canvas === view?.canvas)) {
      this.importDocument(view.canvas, merged);
    }
    return true;
  }

  saveSettings(): Promise<void> { return this.persist(); }

  private async persist(): Promise<void> {
    const state = normalizePluginState({ settings: this.settings, scenes: this.scenes });
    Object.assign(this.settings, state.settings);
    this.scenes = state.scenes;
    await this.saveData(state);
  }
}
