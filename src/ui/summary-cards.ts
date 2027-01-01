import { createLifecycleScope, type LifecycleScope } from "../core/lifecycle-scope";
import {
  extractSummaryBodyContent,
  needsBodyRead,
  resolveFrontmatterSummary,
  resolveSummarySettings,
  summarySettingsSignature,
  type SummarySettings,
} from "../core/summary-source";
import { App, TFile } from "obsidian";
import {
  resolveCardVisualSpec,
  type CardVisualSpec,
  type GroupedExternalLinks,
} from "@spatial-atlas/engine";
import { setExtra } from "../canvas-api";
import type { Canvas, CanvasNode } from "../canvas-types";
import { t } from "../i18n";
import type { CanvasFreeformHost } from "../plugin-contract";
import { icon } from "./dom";
import { ExternalLinksOverlay } from "./external-links";
import { saveNoteSummary } from "./summary-edit-modal";

interface CachedSnippet {
  file: TFile;
  mtime: number;
  settingsSig: string;
  snippet?: string; // Absent while the read is pending.
}

/**
 * Renders Spatial-Atlas-aligned Summary Cards on `.md` file nodes inside Obsidian Canvas:
 * single-click drags, double-click opens original note, configurable summary binding/fallback,
 * and External Connection Badge delegated to `ExternalLinksOverlay`.
 */
export class SummaryCardManager {
  private readonly app: App;
  private readonly extOverlay: ExternalLinksOverlay;
  private readonly snippetCache = new Map<string, CachedSnippet>();
  private readonly fingerprints = new Map<string, string>();
  private readonly editingNodeIds = new Set<string>();
  private metaVersion = 1;
  private tooltipEl: HTMLElement | null = null;
  private syncRaf: number | null = null;
  private focusTimer: number | null = null;

  private readonly scope: LifecycleScope;

  constructor(
    private readonly plugin: CanvasFreeformHost,
    private readonly canvas: Canvas,
    private readonly root: HTMLElement,
    parent?: LifecycleScope,
  ) {
    this.scope = createLifecycleScope(parent);
    this.app = plugin.app;
    this.extOverlay = new ExternalLinksOverlay(plugin, root, (node) => this.currentLinks(node), () => this.hideTooltip());
    this.scope.onDispose(() => this.cleanup());
  }

  bumpMetadataVersion(...paths: (string | undefined)[]): void {
    this.metaVersion++;
    for (const path of paths) if (path) this.snippetCache.delete(path);
    this.extOverlay.invalidate();
  }

  scheduleRefresh(...paths: string[]): void {
    if (!this.scope.isAlive()) return;
    this.bumpMetadataVersion(...paths);
    this.scheduleSync();
  }

  private scheduleSync(): void {
    if (this.syncRaf !== null || !this.scope.isAlive()) return;
    this.syncRaf = this.root.win.requestAnimationFrame(() => {
      this.syncRaf = null;
      this.sync();
    });
  }

  private cancelSync(): void {
    if (this.syncRaf !== null) this.root.win.cancelAnimationFrame(this.syncRaf);
    this.syncRaf = null;
  }

  closePopover(): boolean {
    return this.extOverlay.closePopover();
  }

  hideTooltip(): void {
    this.tooltipEl?.remove();
    this.tooltipEl = null;
  }

  destroy(): void {
    this.scope.dispose();
  }

  private cleanup(): void {
    if (this.focusTimer !== null) this.root.win.clearTimeout(this.focusTimer);
    this.focusTimer = null;
    this.cancelSync();
    this.snippetCache.clear();
    this.extOverlay.destroy();
    this.hideTooltip();
    for (const node of this.canvas.nodes.values()) this.teardownNode(node);
    this.fingerprints.clear();
    this.editingNodeIds.clear();
  }

  private canvasPaths() {
    const inCanvasPaths = new Set<string>();
    for (const n of this.canvas.nodes.values()) {
      if (n.file?.extension === "md") inCanvasPaths.add(n.file.path);
    }
    const inCanvasKey = [...inCanvasPaths].sort().join("\0");
    return { inCanvasPaths, inCanvasKey };
  }

  private currentFile(node: CanvasNode): TFile | null {
    if (!this.scope.isAlive() || this.canvas.nodes.get(node.id) !== node) return null;
    // Canvas can retain the deleted TFile after a note is recreated at the same path.
    const path = node.file?.path;
    const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
    return file instanceof TFile && file.extension === "md" ? file : null;
  }

  private currentLinks(node: CanvasNode): GroupedExternalLinks | null {
    if (this.syncRaf !== null) this.sync();
    const file = this.currentFile(node);
    if (!file || this.plugin.settings.showExternalLinksBadge === false) return null;
    const { inCanvasPaths, inCanvasKey } = this.canvasPaths();
    return this.extOverlay.resolve(file, this.metaVersion, inCanvasPaths, inCanvasKey);
  }

  sync(): void {
    if (!this.scope.isAlive()) return;
    this.cancelSync();
    const summaryEnabled = this.plugin.settings.summaryCardMode ?? true;
    const showExtBadge = this.plugin.settings.showExternalLinksBadge ?? true;
    const summarySettings = resolveSummarySettings(this.plugin.settings);
    const settingsSig = summarySettingsSignature(summarySettings);
    const isTitleOnly = summarySettings.summarySource === "title-only";
    const { inCanvasPaths, inCanvasKey } = this.canvasPaths();

    const seenIds = new Set<string>();
    for (const node of this.canvas.nodes.values()) {
      seenIds.add(node.id);
      const file = this.currentFile(node);
      if (!file) { this.teardownNode(node); continue; }
      if (this.editingNodeIds.has(node.id)) continue;

      const activeSummary = summaryEnabled && node.unknownData?.cpViewMode !== "full";
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
      const fmResolved = summarySettings.summarySource === "frontmatter"
        ? resolveFrontmatterSummary(fm, summarySettings)
        : null;
      const explicitSummary = fmResolved?.text;
      const canEdit = Boolean(fmResolved?.editable);
      const noteType = typeof fm?.["type"] === "string" ? fm["type"].trim() : undefined;
      const visual = resolveCardVisualSpec({
        nodeColor: node.color || undefined,
        noteType,
        defaultBorderColor: "var(--background-modifier-border)",
      });
      const fallback = activeSummary && needsBodyRead(summarySettings, Boolean(explicitSummary))
        ? this.getOrLoadFallbackSnippet(file, summarySettings, settingsSig)
        : "";
      const ext = showExtBadge ? this.extOverlay.resolve(file, this.metaVersion, inCanvasPaths, inCanvasKey) : null;
      const extCount = ext?.total ?? 0;

      const fp = `${activeSummary ? 1 : 0}|${summaryEnabled ? 1 : 0}|${settingsSig}|${canEdit ? 1 : 0}|${fmResolved?.writeKey ?? ""}|${file.path}|${file.stat?.mtime ?? 0}|${visual.accentColor}|${visual.hasExplicitNodeColor ? 1 : 0}|${explicitSummary ?? ""}|${fallback}|${extCount}|${Math.round(node.height)}`;
      if (this.fingerprints.get(node.id) === fp) continue;
      this.fingerprints.set(node.id, fp);

      if (activeSummary) this.renderSummaryOverlay(node, file, visual, explicitSummary, fallback, ext, isTitleOnly, canEdit);
      else this.renderFullModeChrome(node, summaryEnabled, ext);
    }

    for (const id of [...this.fingerprints.keys()]) {
      if (!seenIds.has(id)) {
        this.fingerprints.delete(id);
        this.editingNodeIds.delete(id);
      }
    }
  }

  private teardownNode(node: CanvasNode): void {
    node.nodeEl.removeClass("cp-summary-mode");
    node.nodeEl.querySelector(":scope > .cp-summary-overlay")?.remove();
    node.nodeEl.querySelector(":scope > .cp-full-corner-actions")?.remove();
    this.fingerprints.delete(node.id);
    this.editingNodeIds.delete(node.id);
  }

  private renderFullModeChrome(node: CanvasNode, summaryGloballyEnabled: boolean, ext: GroupedExternalLinks | null): void {
    node.nodeEl.removeClass("cp-summary-mode");
    node.nodeEl.querySelector(":scope > .cp-summary-overlay")?.remove();
    node.nodeEl.querySelector(":scope > .cp-full-corner-actions")?.remove();

    if (!summaryGloballyEnabled && (!ext || ext.total === 0)) return;
    const corner = node.nodeEl.createDiv({ cls: "cp-full-corner-actions" });
    if (summaryGloballyEnabled) {
      const backBtn = corner.createEl("button", {
        cls: "cp-summary-icon-btn cp-card-view-btn",
        attr: { type: "button", "aria-label": t("summaryCardView"), "data-tooltip-position": "top" },
      });
      icon(backBtn, "minimize-2");
      this.stopBubble(backBtn);
      backBtn.addEventListener("click", () => {
        setExtra(node, "cpViewMode", undefined);
        this.fingerprints.delete(node.id);
        this.sync();
      });
    }
    if (ext && ext.total > 0) this.extOverlay.appendBadge(corner, node, ext);
  }

  private renderSummaryOverlay(
    node: CanvasNode, file: TFile, visual: CardVisualSpec,
    explicitSummary: string | undefined, fallback: string, ext: GroupedExternalLinks | null,
    isTitleOnly: boolean, canEdit: boolean,
  ): void {
    node.nodeEl.addClass("cp-summary-mode");
    node.nodeEl.querySelector(":scope > .cp-full-corner-actions")?.remove();
    let overlay = node.nodeEl.querySelector<HTMLElement>(":scope > .cp-summary-overlay");
    if (!overlay) {
      overlay = node.nodeEl.createDiv({ cls: "cp-summary-overlay" });
      overlay.addEventListener("dblclick", (e) => {
        if ((e.target as HTMLElement | null)?.closest("button, textarea, input")) return;
        e.preventDefault();
        e.stopPropagation();
        this.hideTooltip();
        const current = this.currentFile(node);
        if (current) void this.app.workspace.getLeaf("tab").openFile(current);
      });
      overlay.addEventListener("mouseleave", () => this.hideTooltip());
    }
    overlay.empty();
    overlay.toggleClass("is-title-only", isTitleOnly);
    overlay.style.setProperty("--cp-card-accent", visual.accentColor);
    overlay.style.setProperty("--cp-header-bg-mix", `${Math.round(visual.headerBgAlpha * 100)}%`);
    overlay.style.setProperty("--cp-header-border-mix", `${Math.round(visual.headerBorderAlpha * 100)}%`);
    overlay.style.setProperty("--cp-body-tint-mix", `${Math.round(visual.bodyTintAlpha * 100)}%`);

    const header = overlay.createDiv({ cls: "cp-summary-header" });
    header.createSpan({ cls: "cp-summary-dot" });
    header.createSpan({ cls: "cp-summary-title", text: file.basename });
    if (ext && ext.total > 0) this.extOverlay.appendBadge(header, node, ext);

    const actions = header.createDiv({ cls: "cp-summary-actions" });
    if (canEdit) {
      const editBtn = actions.createEl("button", {
        cls: "cp-summary-icon-btn",
        attr: { type: "button", "aria-label": t("editSummary"), "data-tooltip-position": "top" },
      });
      icon(editBtn, "pencil");
      this.stopBubble(editBtn);
      editBtn.addEventListener("click", () => {
        const current = this.currentFile(node);
        if (!current) return;
        const liveFm = this.app.metadataCache.getFileCache(current)?.frontmatter as Record<string, unknown> | undefined;
        const live = resolveFrontmatterSummary(liveFm, resolveSummarySettings(this.plugin.settings));
        if (!live.editable) return;
        this.openInlineSummaryEditor(node, current, overlay!, live.editValue, live.writeKey);
      });
    }

    const fullBtn = actions.createEl("button", {
      cls: "cp-summary-icon-btn",
      attr: { type: "button", "aria-label": t("expandMarkdown"), "data-tooltip-position": "top" },
    });
    icon(fullBtn, "maximize-2");
    this.stopBubble(fullBtn);
    fullBtn.addEventListener("click", () => {
      setExtra(node, "cpViewMode", "full");
      this.fingerprints.delete(node.id);
      this.sync();
    });

    if (isTitleOnly) return;

    const displayText = explicitSummary || fallback;
    const body = overlay.createDiv({
      cls: `cp-summary-body ${displayText ? (explicitSummary ? "is-explicit" : "is-auto") : "is-empty"}`,
      text: displayText || "—",
    });
    if (displayText) {
      body.addEventListener("mouseenter", () => {
        if (body.scrollHeight > body.clientHeight + 3 || node.height < 120) {
          this.showSummaryTooltip(overlay!, file.basename, displayText);
        }
      });
    }
  }

  private openInlineSummaryEditor(node: CanvasNode, file: TFile, overlay: HTMLElement, initial: string, fieldKey: string): void {
    this.editingNodeIds.add(node.id);
    this.hideTooltip();
    overlay.querySelector(".cp-summary-body")?.remove();
    overlay.querySelector(".cp-summary-editor")?.remove();

    const editor = overlay.createDiv({ cls: "cp-summary-editor" });
    this.stopBubble(editor);
    const placeholder = t("summaryFieldPlaceholder").replace("{field}", fieldKey);
    const area = editor.createEl("textarea", { cls: "cp-summary-textarea", attr: { placeholder } });
    area.value = initial;

    const bar = editor.createDiv({ cls: "cp-summary-edit-bar" });
    const cancelBtn = bar.createEl("button", { cls: "cp-card-mini-pill", text: t("cancel"), attr: { type: "button" } });
    const saveBtn = bar.createEl("button", { cls: "cp-card-mini-pill is-primary", text: t("save"), attr: { type: "button" } });

    const closeEditor = () => {
      this.editingNodeIds.delete(node.id);
      this.fingerprints.delete(node.id);
      this.sync();
    };
    const commit = async () => {
      try {
        const clean = await saveNoteSummary(this.app, file, area.value, fieldKey, this.scope);
        if (this.scope.isAlive() && clean !== null) this.bumpMetadataVersion(file.path);
      } finally {
        if (this.scope.isAlive()) closeEditor();
      }
    };

    cancelBtn.addEventListener("click", closeEditor);
    saveBtn.addEventListener("click", () => void commit());
    area.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      e.stopPropagation();
      if (e.key === "Escape") { e.preventDefault(); closeEditor(); return; }
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void commit(); }
    });
    if (this.focusTimer !== null) this.root.win.clearTimeout(this.focusTimer);
    this.focusTimer = this.root.win.setTimeout(() => {
      this.focusTimer = null;
      if (!this.scope.isAlive() || !area.isConnected) return;
      area.focus();
      area.select();
    }, 10);
  }

  private showSummaryTooltip(anchorEl: HTMLElement, title: string, summary: string): void {
    this.hideTooltip();
    const tip = this.root.createDiv({ cls: "cp-summary-tooltip" });
    tip.createDiv({ cls: "cp-summary-tooltip-title", text: title });
    tip.createDiv({ cls: "cp-summary-tooltip-text", text: summary });
    const rootRect = this.root.getBoundingClientRect();
    const r = anchorEl.getBoundingClientRect();
    tip.style.left = `${Math.round(Math.max(12, Math.min(rootRect.width - 280, r.left - rootRect.left)))}px`;
    tip.style.top = `${Math.round(Math.max(12, r.top - rootRect.top - 8))}px`;
    this.tooltipEl = tip;
  }

  private getOrLoadFallbackSnippet(file: TFile, summarySettings: SummarySettings, settingsSig: string): string {
    const path = file.path;
    const mtime = file.stat?.mtime ?? 0;
    const hit = this.snippetCache.get(path);
    if (hit?.file === file && hit.mtime === mtime && hit.settingsSig === settingsSig) return hit.snippet ?? "";
    // A deleted file can remain on the canvas until the host updates its nodes.
    if (this.app.vault.getAbstractFileByPath(path) !== file) return "";

    // The entry doubles as a request token. A path can be reused before the old read settles.
    const entry: CachedSnippet = { file, mtime, settingsSig };
    this.snippetCache.set(path, entry);
    void this.app.vault.cachedRead(file).then((raw) => {
      if (this.snippetCache.get(path) !== entry) return;
      if (file.path !== path || (file.stat?.mtime ?? 0) !== mtime) {
        this.snippetCache.delete(path);
        this.scheduleSync();
        return;
      }
      entry.snippet = extractSummaryBodyContent(raw, summarySettings);
      this.scheduleSync();
    }).catch(() => {
      if (this.snippetCache.get(path) === entry) this.snippetCache.delete(path);
    });
    return "";
  }

  private stopBubble(el: HTMLElement): void {
    const stop = (e: Event) => e.stopPropagation();
    for (const evt of ["pointerdown", "mousedown", "click", "dblclick"]) el.addEventListener(evt, stop);
  }
}
