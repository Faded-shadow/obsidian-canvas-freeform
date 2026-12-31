import { App, TFile } from "obsidian";
import {
  extractWikilinkTargets,
  groupExternalLinks,
  type ExternalLinkEntry,
  type GroupedExternalLinks,
} from "@spatial-atlas/engine";
import type { CanvasNode } from "../canvas-types";
import { t } from "../i18n";
import type { CanvasFreeformHost } from "../plugin-contract";
import { icon } from "./dom";

interface CachedExtLinks {
  key: string;
  grouped: GroupedExternalLinks;
}

/** Builds a reverse backlink index (`targetPath -> Set<sourcePath>`) once per metadata revision. */
export function buildReverseLinkIndex(
  resolvedLinks: Record<string, Record<string, number> | undefined> | undefined,
): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>();
  if (!resolvedLinks) return index;
  for (const [srcPath, targets] of Object.entries(resolvedLinks)) {
    if (!targets) continue;
    for (const targetPath of Object.keys(targets)) {
      if (targetPath === srcPath) continue;
      let incoming = index.get(targetPath);
      if (!incoming) {
        incoming = new Set();
        index.set(targetPath, incoming);
      }
      incoming.add(srcPath);
    }
  }
  return index;
}

/**
 * Owns the per-revision reverse backlink index, per-card external-connection cache,
 * corner `↗ N` badge, and floating external-connections popover with Spatial Atlas jump.
 */
export class ExternalLinksOverlay {
  private readonly app: App;
  private readonly extCache = new Map<string, CachedExtLinks>();
  private reverseLinks: Map<string, Set<string>> | null = null;
  private reverseLinksVersion = -1;
  private popoverEl: HTMLElement | null = null;
  private popoverOwnerId: string | null = null;

  constructor(
    private readonly plugin: CanvasFreeformHost,
    private readonly root: HTMLElement,
    private readonly currentLinks: (node: CanvasNode) => GroupedExternalLinks | null,
    private readonly onPopoverOpen?: () => void,
  ) {
    this.app = plugin.app;
    this.root.doc.addEventListener("pointerdown", this.onDocPointerDown, true);
  }

  invalidate(): void {
    this.closePopover();
    this.extCache.clear();
    this.reverseLinks = null;
    this.reverseLinksVersion = -1;
  }

  closePopover(): boolean {
    if (!this.popoverEl) return false;
    this.popoverEl.remove();
    this.popoverEl = null;
    this.popoverOwnerId = null;
    return true;
  }

  destroy(): void {
    this.root.doc.removeEventListener("pointerdown", this.onDocPointerDown, true);
    this.closePopover();
    this.invalidate();
  }

  resolve(file: TFile, metaVersion: number, inCanvasPaths: ReadonlySet<string>, inCanvasKey: string): GroupedExternalLinks {
    const key = `${metaVersion}|${inCanvasKey}`;
    const cached = this.extCache.get(file.path);
    if (cached && cached.key === key) return cached.grouped;

    const candidates: ExternalLinkEntry[] = [];
    const resolveMd = (rawTarget: string, fromPath: string): TFile | null => {
      const dest = this.app.metadataCache.getFirstLinkpathDest(rawTarget, fromPath);
      return dest instanceof TFile && dest.extension === "md" ? dest : null;
    };

    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
    for (const target of extractWikilinkTargets(fm?.["up"])) {
      const dest = resolveMd(target, file.path);
      if (dest) candidates.push({ path: dest.path, label: dest.basename, role: "up" });
    }
    for (const target of extractWikilinkTargets(fm?.["related"])) {
      const dest = resolveMd(target, file.path);
      if (dest) candidates.push({ path: dest.path, label: dest.basename, role: "related" });
    }

    const resolvedLinks = this.app.metadataCache.resolvedLinks ?? {};
    for (const targetPath of Object.keys(resolvedLinks[file.path] ?? {})) {
      const dest = this.app.vault.getAbstractFileByPath(targetPath);
      if (dest instanceof TFile && dest.extension === "md") {
        candidates.push({ path: dest.path, label: dest.basename, role: "mention" });
      }
    }

    const incomingSources = this.getReverseLinks(metaVersion).get(file.path);
    if (incomingSources) {
      for (const srcPath of incomingSources) {
        const srcFile = this.app.vault.getAbstractFileByPath(srcPath);
        if (!(srcFile instanceof TFile) || srcFile.extension !== "md") continue;
        const srcFm = this.app.metadataCache.getFileCache(srcFile)?.frontmatter as Record<string, unknown> | undefined;
        const srcUps = extractWikilinkTargets(srcFm?.["up"]).map((u) => resolveMd(u, srcPath)?.path);
        const srcRelated = extractWikilinkTargets(srcFm?.["related"]).map((r) => resolveMd(r, srcPath)?.path);
        const role = srcUps.includes(file.path) ? "down" : srcRelated.includes(file.path) ? "related" : "mention";
        candidates.push({ path: srcFile.path, label: srcFile.basename, role });
      }
    }

    const grouped = groupExternalLinks(file.path, inCanvasPaths, candidates);
    this.extCache.set(file.path, { key, grouped });
    return grouped;
  }

  appendBadge(container: HTMLElement, node: CanvasNode, ext: GroupedExternalLinks): void {
    const label = t("externalLinksCount").replace("{count}", String(ext.total));
    const badge = container.createEl("button", {
      cls: "cp-ext-badge",
      text: `↗ ${ext.total}`,
      attr: { type: "button", "aria-label": label, "data-tooltip-position": "top" },
    });
    this.stopBubble(badge);
    badge.addEventListener("click", () => {
      if (this.popoverOwnerId === node.id && this.popoverEl) { this.closePopover(); return; }
      // A refresh may replace the badge, or change its sources without changing the count.
      const current = this.currentLinks(node);
      const anchor = node.nodeEl.querySelector<HTMLElement>(".cp-ext-badge");
      if (current?.total && anchor?.isConnected) this.openPopover(node, anchor, current);
    });
  }

  private getReverseLinks(metaVersion: number): Map<string, Set<string>> {
    if (!this.reverseLinks || this.reverseLinksVersion !== metaVersion) {
      this.reverseLinks = buildReverseLinkIndex(this.app.metadataCache.resolvedLinks);
      this.reverseLinksVersion = metaVersion;
    }
    return this.reverseLinks;
  }

  private openPopover(node: CanvasNode, anchorEl: HTMLElement, ext: GroupedExternalLinks): void {
    this.closePopover();
    this.onPopoverOpen?.();
    const pop = this.root.createDiv({ cls: "cp-ext-popover" });
    this.stopBubble(pop);
    this.popoverEl = pop;
    this.popoverOwnerId = node.id;

    const head = pop.createDiv({ cls: "cp-ext-pop-head" });
    head.createSpan({ text: `${node.file?.basename ?? ""} · ${ext.total}` });
    if (this.plugin.hasSpatialAtlas() && node.file) {
      const mapBtn = head.createEl("button", {
        cls: "cp-ext-row-loc",
        attr: { type: "button", "aria-label": t("locateInAtlas"), "data-tooltip-position": "top" },
      });
      icon(mapBtn, "map");
      mapBtn.addEventListener("click", () => {
        this.closePopover();
        if (node.file) void this.plugin.revealInSpatialAtlas(node.file.path);
      });
    }

    const sections: Array<[string, ExternalLinkEntry[]]> = [
      [t("extRoleUp"), ext.up],
      [t("extRoleDown"), ext.down],
      [t("extRoleRelated"), ext.related],
      [t("extRoleMention"), ext.mention],
    ];
    const body = pop.createDiv({ cls: "cp-ext-pop-body" });
    for (const [title, items] of sections) {
      if (!items.length) continue;
      body.createDiv({ cls: "cp-ext-group-title", text: `${title} (${items.length})` });
      for (const item of items) {
        const row = body.createDiv({ cls: "cp-ext-row" });
        const linkBtn = row.createEl("button", { cls: "cp-ext-row-main", text: item.label, attr: { type: "button", title: item.path } });
        linkBtn.addEventListener("click", () => {
          this.closePopover();
          const f = this.app.vault.getAbstractFileByPath(item.path);
          if (f instanceof TFile) void this.app.workspace.getLeaf("tab").openFile(f);
        });
        if (this.plugin.hasSpatialAtlas()) {
          const locBtn = row.createEl("button", {
            cls: "cp-ext-row-loc",
            attr: { type: "button", "aria-label": t("locateInAtlas"), "data-tooltip-position": "top" },
          });
          icon(locBtn, "map-pin");
          locBtn.addEventListener("click", () => {
            this.closePopover();
            void this.plugin.revealInSpatialAtlas(item.path);
          });
        }
      }
    }

    const rootRect = this.root.getBoundingClientRect();
    const anchorRect = anchorEl.getBoundingClientRect();
    pop.style.left = `${Math.round(Math.max(10, Math.min(rootRect.width - 274, anchorRect.left - rootRect.left)))}px`;
    pop.style.top = `${Math.round(Math.max(12, Math.min(rootRect.height - 260, anchorRect.bottom - rootRect.top + 6)))}px`;
  }

  private stopBubble(el: HTMLElement): void {
    const stop = (e: Event) => e.stopPropagation();
    for (const evt of ["pointerdown", "mousedown", "click", "dblclick"]) el.addEventListener(evt, stop);
  }

  private readonly onDocPointerDown = (e: PointerEvent): void => {
    if (this.popoverEl && !(e.target && this.popoverEl.contains(e.target as Node))) this.closePopover();
  };
}
