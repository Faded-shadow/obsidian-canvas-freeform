import { App, Menu } from "obsidian";
import { animateView, selectedNodes } from "../canvas-api";
import type { Canvas, CanvasView } from "../canvas-types";
import type { ToolMode } from "../core/gesture-policy";
import type { ShapeKind } from "../core/shapes";
import { t } from "../i18n";
import type { CanvasFreeformHost } from "../plugin-contract";
import { divider, icon, iconButton } from "./dom";
import { exportCanvas } from "./export";

export type InsertActionKind = "text" | "note" | "media" | "device" | "link" | "group";

export interface MainToolbarHost {
  readonly app: App;
  readonly root: HTMLElement;
  readonly canvas: Canvas;
  readonly view: CanvasView;
  readonly plugin: Pick<CanvasFreeformHost<Canvas>, "settings" | "saveSettings" | "forEachController" | "hasSpatialAtlas" | "revealInSpatialAtlas">;
  readonly isDrawing: boolean;
  tool(): ToolMode;
  layoutLocked(): boolean;
  toggleLayoutLock(): void;
  toggleTool(): void;
  addSticky(): void;
  openShapePicker(anchor: HTMLElement, onPick: (kind: ShapeKind | null) => void): void;
  addShape(kind: ShapeKind): void;
  enterDraw(): Promise<void>;
  toggleScenes(): void;
  isScenesOpen(): boolean;
  toggleSearch(): void;
  isSearchOpen(): boolean;
  closePopovers(): void;
  onInsertAction(kind: InsertActionKind): void;
}

/**
 * Primary bottom floating toolbar, collapsed restore button, Insert/More menus,
 * dirty-signature button state sync, and Android `.mobile-navbar` clearance observer.
 */
export class MainToolbar {
  readonly el: HTMLElement;
  private readonly expandButton: HTMLButtonElement;
  private readonly toolButtons = new Map<string, HTMLButtonElement>();
  private toolbarCollapsed = false;
  private resizeObserver: ResizeObserver | null = null;
  private lastUiSig = "";

  constructor(private readonly host: MainToolbarHost) {
    const bar = (this.el = host.root.createDiv({ cls: "cp-toolbar cp-main-toolbar" }));
    const add = (key: string, ic: string, label: string, onClick: (ev: MouseEvent, el: HTMLButtonElement) => void) => {
      const btn = iconButton(bar, { icon: ic, label, onClick });
      btn.dataset.key = key;
      this.toolButtons.set(key, btn);
    };
    add("lock", "lock-open", t("layoutLock"), () => host.toggleLayoutLock());
    add("select", "mouse-pointer-2", t("select"), () => host.toggleTool());
    divider(bar);
    add("sticky", "sticky-note", t("sticky"), () => host.addSticky());
    add("shape", "shapes", t("shape"), (_, el) => host.openShapePicker(el, (k) => k && host.addShape(k)));
    add("insert", "plus", t("insert"), (ev) => this.openInsertMenu(ev));
    add("draw", "pencil", t("draw"), () => void host.enterDraw());
    divider(bar);
    add("undo", "undo-2", t("undo"), () => host.canvas.undo());
    add("redo", "redo-2", t("redo"), () => host.canvas.redo());
    divider(bar);
    add("scenes", "clapperboard", t("scenes"), () => host.toggleScenes());
    add("search", "search", t("search"), () => host.toggleSearch());
    add("more", "more-horizontal", t("more"), (ev) => this.openMoreMenu(ev));
    divider(bar);
    add("collapse", "chevron-down", t("collapseToolbar"), () => this.toggle());

    this.expandButton = iconButton(host.root, {
      icon: "panel-bottom",
      label: t("expandToolbar"),
      cls: "cp-toolbar-restore",
      onClick: () => this.toggle(),
    });
    this.expandButton.setAttr("aria-expanded", "false");

    this.layoutChrome();
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.layoutChrome());
      this.resizeObserver.observe(host.root);
    }
  }

  toggle(): void {
    if (this.host.isDrawing) return;
    this.host.closePopovers();
    this.toolbarCollapsed = !this.toolbarCollapsed;
    this.host.root.toggleClass("is-toolbar-collapsed", this.toolbarCollapsed);
    if (this.toolbarCollapsed) this.expandButton.focus({ preventScroll: true });
    else this.toolButtons.get("collapse")?.focus({ preventScroll: true });
  }

  /** Keeps floating bars clear of Obsidian's mobile navbar and adapts to narrow screens. */
  layoutChrome(): void {
    const rootRect = this.host.root.getBoundingClientRect();
    this.host.root.toggleClass("is-narrow", rootRect.width < 440);
    let bottom = 14;
    const nav = this.host.root.doc.querySelector<HTMLElement>(".mobile-navbar");
    if (nav && (typeof nav.checkVisibility === "function"
      ? nav.checkVisibility({ visibilityProperty: true })
      : nav.isConnected && nav.offsetHeight > 0 && nav.win.getComputedStyle(nav).visibility !== "hidden")) {
      const r = nav.getBoundingClientRect();
      if (r.top < rootRect.bottom && r.bottom > rootRect.top + rootRect.height / 2) {
        bottom = Math.max(bottom, rootRect.bottom - r.top + 10);
      }
    }
    const value = `${Math.round(bottom)}px`;
    if (this.host.root.style.getPropertyValue("--cp-bottom") !== value) {
      this.host.root.style.setProperty("--cp-bottom", value);
    }
  }

  /** Syncs toolbar button states when dirty signature changes; returns true on change. */
  syncState(): boolean {
    const c = this.host.canvas;
    const canUndo = !!c.history?.canUndo?.();
    const canRedo = !!c.history?.canRedo?.();
    const locked = this.host.layoutLocked();
    const tool = this.host.tool();
    const scenesOpen = this.host.isScenesOpen();
    const searchOpen = this.host.isSearchOpen();
    const uiSig = `${locked ? 1 : 0}|${tool}|${scenesOpen ? 1 : 0}|${searchOpen ? 1 : 0}|${canUndo ? 1 : 0}|${canRedo ? 1 : 0}|${this.host.view.file?.path ?? ""}`;
    if (uiSig === this.lastUiSig) return false;
    this.lastUiSig = uiSig;

    const lockBtn = this.toolButtons.get("lock")!;
    const wantLockIcon = locked ? "lock" : "lock-open";
    if (lockBtn.dataset.icon !== wantLockIcon) {
      lockBtn.dataset.icon = wantLockIcon;
      icon(lockBtn, wantLockIcon);
      lockBtn.setAttr("aria-label", locked ? t("layoutUnlock") : t("layoutLock"));
    }
    lockBtn.toggleClass("is-active", locked);
    this.toolButtons.get("select")!.toggleClass("is-active", tool === "select");
    this.toolButtons.get("scenes")!.toggleClass("is-active", scenesOpen);
    this.toolButtons.get("search")?.toggleClass("is-active", searchOpen);
    this.toolButtons.get("undo")!.disabled = !canUndo;
    this.toolButtons.get("redo")!.disabled = !canRedo;
    return true;
  }

  private openInsertMenu(ev: MouseEvent): void {
    const menu = new Menu();
    menu.addItem((i) => i.setTitle(t("text")).setIcon("type").onClick(() => this.host.onInsertAction("text")));
    menu.addItem((i) => i.setTitle(t("note")).setIcon("file-text").onClick(() => this.host.onInsertAction("note")));
    menu.addItem((i) => i.setTitle(t("media")).setIcon("image").onClick(() => this.host.onInsertAction("media")));
    menu.addItem((i) => i.setTitle(t("fromDevice")).setIcon("smartphone").onClick(() => this.host.onInsertAction("device")));
    menu.addItem((i) => i.setTitle(t("link")).setIcon("link").onClick(() => this.host.onInsertAction("link")));
    menu.addItem((i) => i.setTitle(t("group")).setIcon("frame").onClick(() => this.host.onInsertAction("group")));
    menu.showAtMouseEvent(ev);
  }

  private openMoreMenu(ev: MouseEvent): void {
    const c = this.host.canvas;
    const s = this.host.plugin.settings;
    const menu = new Menu();
    menu.addItem((i) => i.setTitle(t("fitAll")).setIcon("maximize").onClick(() => c.zoomToFit()));
    menu.addItem((i) => i.setTitle(t("zoom100")).setIcon("scan").onClick(() => animateView(c, c.x, c.y, 0)));
    if (c.selection.size) menu.addItem((i) => i.setTitle(t("zoomSelection")).setIcon("scan-search").onClick(() => c.zoomToSelection()));
    if (this.host.plugin.hasSpatialAtlas() && this.host.view.file) {
      const canvasPath = this.host.view.file.path;
      menu.addSeparator();
      menu.addItem((i) =>
        i.setTitle(t("openCanvasInAtlas")).setIcon("map").onClick(() => void this.host.plugin.revealInSpatialAtlas(canvasPath)),
      );
    }
    menu.addSeparator();
    menu.addItem((i) =>
      i.setTitle(t("showGrid")).setIcon("grid-3x3").setChecked(s.showGrid).onClick(async () => {
        s.showGrid = !s.showGrid;
        await this.host.plugin.saveSettings();
        this.host.plugin.forEachController((ctl) => ctl.applyGrid());
      }),
    );
    menu.addItem((i) => i.setTitle(t("snapGrid")).setIcon("layout-grid").setChecked(c.options.snapToGrid).onClick(() => c.toggleGridSnapping()));
    menu.addItem((i) => i.setTitle(t("snapObjects")).setIcon("magnet").setChecked(c.options.snapToObjects).onClick(() => c.toggleObjectSnapping()));
    menu.addSeparator();
    const only = () => (c.selection.size ? new Set(selectedNodes(c).map((n) => n.id)) : undefined);
    menu.addItem((i) => i.setTitle(t("exportPng")).setIcon("image-down").onClick(() => void exportCanvas(this.host.app, c, "png", only())));
    menu.addItem((i) => i.setTitle(t("exportSvg")).setIcon("file-image").onClick(() => void exportCanvas(this.host.app, c, "svg", only())));
    menu.addItem((i) => i.setTitle(t("exportPdf")).setIcon("file-text").onClick(() => void exportCanvas(this.host.app, c, "pdf", only())));
    menu.showAtMouseEvent(ev);
  }

  destroy(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.el.remove();
    this.expandButton.remove();
  }
}
