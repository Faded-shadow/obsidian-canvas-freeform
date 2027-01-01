import { describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import type { Canvas } from "../src/canvas-types";
import type { CanvasFreeformHost } from "../src/plugin-contract";
import { SummaryCardManager } from "../src/ui/summary-cards";

vi.mock("obsidian", () => ({
  TFile: class {
    extension = "md";
    stat = { mtime: 1 };
    constructor(public path: string) {}
    get basename() { return this.path.slice(0, -3); }
  },
  getIcon: () => true, setIcon: vi.fn(), getLanguage: () => "en", Modal: class {}, Notice: class {},
}));

class El {
  children: El[] = [];
  value = "";
  style = { setProperty: vi.fn() };
  click = () => {};
  dblclick = () => {};
  addClass(c: string) { if (c && !this.cls.split(" ").includes(c)) this.cls = `${this.cls} ${c}`.trim(); }
  removeClass(c: string) { this.cls = this.cls.split(" ").filter(x => x && x !== c).join(" "); }
  toggleClass(c: string, on: boolean) { if (on) this.addClass(c); else this.removeClass(c); }
  constructor(public cls = "", public text = "", private parent?: El, public attr: Record<string, string> = {}) {}
  get isConnected(): boolean { return !this.parent || (this.parent.children.includes(this) && this.parent.isConnected); }
  getBoundingClientRect() {
    if (!this.isConnected) throw new Error("detached anchor");
    return { left: 0, top: 0, bottom: 5, width: 600, height: 400 };
  }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
  empty() { this.children = []; }
  addEventListener(type: string, fn: (event: Event) => void) {
    if (type === "click") this.click = () => fn(new Event(type));
    if (type === "dblclick") this.dblclick = () => fn(new Event(type));
  }
  createDiv({ cls = "", text = "", attr = {} }: { cls?: string; text?: string; attr?: Record<string, string> } = {}) {
    const child = new El(cls, text, this, attr);
    this.children.push(child);
    return child;
  }
  createSpan = this.createDiv;
  createEl(_tag: string, options: { cls: string; text?: string; attr?: Record<string, string> }) { return this.createDiv(options); }
  querySelectorAll(selector: string): El[] {
    const cls = selector.split(".").pop()!;
    const out: El[] = [];
    for (const child of this.children) {
      if (child.cls.split(" ").includes(cls)) out.push(child);
      out.push(...child.querySelectorAll(selector));
    }
    return out;
  }
  querySelector(selector: string): El | undefined {
    const cls = selector.split(".").pop()!;
    for (const child of this.children) {
      if (child.cls.split(" ").includes(cls)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
  }
}

function fixture() {
  let id = 0;
  const frames = new Map<number, () => void>();
  const root = Object.assign(new El(), {
    doc: { visibilityState: "visible", addEventListener: vi.fn(), removeEventListener: vi.fn() },
    win: {
      setTimeout: vi.fn(() => 42), clearTimeout: vi.fn(),
      requestAnimationFrame(cb: () => void) { frames.set(id, cb); return id++; },
      cancelAnimationFrame(key: number) { frames.delete(key); },
    },
  });
  const frame = () => {
    if (root.doc.visibilityState === "hidden") return;
    for (const [key, cb] of [...frames]) if (frames.delete(key)) cb();
  };
  const files = new Map<string, TFile>();
  function file(path: string) {
    const f = new (TFile as unknown as new (p: string) => TFile)(path);
    files.set(path, f);
    return f;
  }
  const target = file("A.md"), source = file("B.md"), other = file("C.md");
  const node = { id: "1", file: target, nodeEl: new El(), height: 200, unknownData: { cpViewMode: "" } };
  const nodes = new Map([[node.id, node]]);
  const links: Record<string, Record<string, number>> = { [source.path]: { [target.path]: 1 } };
  const scans = vi.fn(Reflect.ownKeys);
  const fm: Record<string, unknown> = { summary: "original" };
  const settings: Record<string, unknown> = { summaryCardMode: true, showExternalLinksBadge: true };
  const requests: Array<{ file: TFile; finish: (text: string) => void; fail: () => void }> = [];
  function cachedRead(file: TFile) {
    return new Promise<string>((finish, fail) => requests.push({ file, finish, fail }));
  }
  const openFile = vi.fn();
  const processFrontMatter = vi.fn();
  const getFileCache = vi.fn((_file: TFile) => ({ frontmatter: fm }));
  const app = {
    workspace: { getLeaf: () => ({ openFile }) },
    fileManager: { processFrontMatter },
    vault: { cachedRead, getAbstractFileByPath: (p: string) => files.get(p) },
    metadataCache: { resolvedLinks: new Proxy(links, { ownKeys: scans }), getFileCache },
  };
  const host = { app, settings, hasSpatialAtlas: () => false } as unknown as CanvasFreeformHost;
  const mgr = new SummaryCardManager(host, { nodes } as unknown as Canvas, root as unknown as HTMLElement);
  const sync = vi.spyOn(mgr, "sync");
  const body = (card = node) => card.nodeEl.querySelector(".cp-summary-body")?.text;
  return { root, frame, frames, mgr, sync, scans, node, nodes, links, target, source, other, settings, fm, file, files, requests, body, openFile, processFrontMatter, getFileCache };
}

describe("summary refresh", () => {
  it("batches each view independently across suspended frames and rebuilds once per visible burst", () => {
    const views = [fixture(), fixture()];
    for (const v of views) {
      v.mgr.sync();
      v.root.doc.visibilityState = "hidden";
      for (let i = 0; i < 10; i++) v.mgr.scheduleRefresh(v.source.path);
      v.mgr.scheduleRefresh();
      v.frame();
      expect(v.frames.size).toBe(1);
      expect(v.scans).toHaveBeenCalledTimes(1);
    }
    for (const v of views) {
      v.root.doc.visibilityState = "visible";
      v.frame();
      expect(v.sync).toHaveBeenCalledTimes(2);
      expect(v.scans).toHaveBeenCalledTimes(2);
      v.mgr.scheduleRefresh();
      v.mgr.sync();
      v.frame();
      expect(v.sync).toHaveBeenCalledTimes(3);
      expect(v.frames.size).toBe(0);
      v.mgr.destroy();
    }
  });

  it("closes stale popovers, re-resolves equal-count swaps and uses the replacement anchor", () => {
    const { mgr, node, links, source, other, target, root, frames, frame, scans } = fixture();
    mgr.sync();
    const badge = node.nodeEl.querySelector(".cp-ext-badge")!;
    const row = () => root.querySelector(".cp-ext-row-main")?.text;
    badge.click();
    expect(row()).toBe("B");
    delete links[source.path];
    links[other.path] = { [target.path]: 1 };
    mgr.scheduleRefresh(source.path, other.path);
    expect(row()).toBeUndefined();
    badge.click();
    expect(row()).toBe("C");
    expect(frames.size).toBe(0);
    frame();
    expect(scans).toHaveBeenCalledTimes(2);
    mgr.closePopover();
    badge.click();
    expect(row()).toBe("C");
    links[source.path] = { [target.path]: 1 };
    mgr.scheduleRefresh();
    badge.click();
    expect(badge.isConnected).toBe(false);
    expect(row()).toBeDefined();
    delete links[source.path];
    delete links[other.path];
    mgr.scheduleRefresh(other.path);
    node.nodeEl.querySelector(".cp-ext-badge")!.click();
    expect(row()).toBeUndefined();
    expect(node.nodeEl.querySelector(".cp-ext-badge")).toBeUndefined();
    mgr.destroy();
  });

  it("starts editing from current metadata and preserves the draft across the queued sync", () => {
    const { mgr, node, fm, frame, target } = fixture();
    vi.stubGlobal("window", { setTimeout: vi.fn() });
    try {
      mgr.sync();
      fm.summary = "latest";
      mgr.scheduleRefresh(target.path);
      node.nodeEl.querySelector(".cp-summary-icon-btn")!.click();
      const area = node.nodeEl.querySelector(".cp-summary-textarea")!;
      expect(area.value).toBe("latest");
      area.value = "draft";
      frame();
      expect(node.nodeEl.querySelector(".cp-summary-textarea")?.value).toBe("draft");
    } finally {
      vi.unstubAllGlobals();
      mgr.destroy();
    }
  });

  it("cancels pending work, including RAF id zero, and ignores late clicks after destroy", () => {
    const { mgr, node, frame, frames, sync, scans } = fixture();
    mgr.sync();
    const badge = node.nodeEl.querySelector(".cp-ext-badge")!;
    mgr.scheduleRefresh();
    mgr.destroy();
    mgr.scheduleRefresh();
    badge.click();
    expect(frames.size).toBe(0);
    frame();
    expect(sync).toHaveBeenCalledTimes(1);
    expect(scans).toHaveBeenCalledTimes(1);
  });

  it("uses the live file for refresh and existing controls while the node retains the deleted file", async () => {
    const { mgr, node, target, file, files, frame, links, source, other, root, fm,
      getFileCache, openFile, processFrontMatter } = fixture();
    vi.stubGlobal("window", { setTimeout: vi.fn() });
    try {
      mgr.sync();
      const overlay = node.nodeEl.querySelector(".cp-summary-overlay")!;
      const pencil = overlay.querySelector(".cp-summary-icon-btn")!;
      const badge = overlay.querySelector(".cp-ext-badge")!;
      files.delete(target.path);
      const fresh = file(target.path);
      delete links[source.path];
      links[other.path] = { [fresh.path]: 1 };
      getFileCache.mockClear();
      mgr.scheduleRefresh(fresh.path);
      frame();
      expect(getFileCache.mock.calls[0][0]).toBe(fresh);
      expect(pencil.isConnected && badge.isConnected).toBe(true);
      badge.click();
      expect(root.querySelector(".cp-ext-row-main")?.text).toBe("C");
      overlay.dblclick();
      expect(openFile.mock.calls[0][0]).toBe(fresh);
      fm.summary = "latest";
      pencil.click();
      expect(overlay.querySelector(".cp-summary-textarea")?.value).toBe("latest");
      overlay.querySelector(".is-primary")!.click();
      expect(processFrontMatter.mock.calls[0][0]).toBe(fresh);
      await Promise.resolve();
      await Promise.resolve();
      expect(getFileCache.mock.calls.some(([f]) => f === target)).toBe(false);
      expect(node.file).toBe(target);
    } finally {
      vi.unstubAllGlobals();
      mgr.destroy();
    }
  });

  it("cancels pending editor focus on teardown", () => {
    const { mgr, node, root } = fixture();
    mgr.sync();
    node.nodeEl.querySelector(".cp-summary-icon-btn")!.click();
    expect(root.win.setTimeout).toHaveBeenCalledOnce();
    mgr.destroy();
    expect(root.win.clearTimeout).toHaveBeenCalledWith(42);
  });

  it("restores a card after deletion removes its inline editor", () => {
    const { mgr, node, target, files, file, body } = fixture();
    vi.stubGlobal("window", { setTimeout: vi.fn() });
    try {
      mgr.sync();
      node.nodeEl.querySelector(".cp-summary-icon-btn")!.click();
      expect(node.nodeEl.querySelector(".cp-summary-editor")).toBeDefined();
      files.delete(target.path);
      mgr.sync();
      expect(node.nodeEl.querySelector(".cp-summary-overlay")).toBeUndefined();
      file(target.path);
      mgr.sync();
      expect(body()).toBe("original");
    } finally {
      vi.unstubAllGlobals();
      mgr.destroy();
    }
  });

  it("edits a replacement file even when the existing button and fingerprint are unchanged", () => {
    const { mgr, node, target, file, frame } = fixture();
    vi.stubGlobal("window", { setTimeout: vi.fn() });
    try {
      mgr.sync();
      const pencil = node.nodeEl.querySelector(".cp-summary-icon-btn")!;
      node.file = file(target.path);
      mgr.scheduleRefresh(target.path);
      frame();
      expect(pencil.isConnected).toBe(true);
      pencil.click();
      expect(node.nodeEl.querySelector(".cp-summary-textarea")?.value).toBe("original");
    } finally {
      vi.unstubAllGlobals();
      mgr.destroy();
    }
  });
});

describe("fallback snippets", () => {
  function setup() {
    const view = fixture();
    view.fm.summary = "";
    return view;
  }

  it("keeps badges but skips reads while disabled or full, then shares one read across active cards", async () => {
    const { mgr, settings, node, nodes, requests, body, frame, frames, sync } = setup();
    settings.summaryCardMode = false;
    mgr.sync();
    expect(node.nodeEl.querySelector(".cp-ext-badge")).toBeDefined();
    expect(requests).toHaveLength(0);
    settings.summaryCardMode = true;
    node.unknownData.cpViewMode = "full";
    mgr.sync();
    expect(requests).toHaveLength(0);
    expect(body()).toBeUndefined();
    const second = { ...node, id: "2", nodeEl: new El(), unknownData: { cpViewMode: "" } };
    nodes.set(second.id, second);
    mgr.sync();
    node.unknownData.cpViewMode = "";
    mgr.sync();
    expect(body()).toBe("—");
    expect(requests).toHaveLength(1);
    mgr.scheduleRefresh();
    requests[0].finish("Shared snippet");
    await Promise.resolve();
    expect(frames.size).toBe(1);
    frame();
    expect(sync).toHaveBeenCalledTimes(5);
    expect(body()).toBe("Shared snippet");
    expect(body(second)).toBe("Shared snippet");
    node.unknownData.cpViewMode = "full";
    mgr.sync();
    expect(body()).toBeUndefined();
    expect(requests).toHaveLength(1);
    mgr.destroy();
  });

  it("invalidates on mtime and same-mtime frontmatter edits, without showing old text", async () => {
    const { mgr, target, fm, requests, body, frame, frames } = setup();
    mgr.sync();
    requests[0].finish("First snippet");
    await Promise.resolve();
    mgr.sync();
    expect(frames.size).toBe(0);
    expect(body()).toBe("First snippet");
    target.stat.mtime++;
    mgr.sync();
    expect(body()).toBe("—");
    target.stat.mtime++;
    mgr.sync();
    requests[2].finish("Newest snippet");
    requests[1].finish("Outdated snippet");
    await Promise.resolve();
    frame();
    expect(body()).toBe("Newest snippet");
    fm.summary = "Explicit";
    mgr.scheduleRefresh(target.path);
    frame();
    expect(body()).toBe("Explicit");
    expect(requests).toHaveLength(3);
    fm.summary = "";
    mgr.scheduleRefresh(target.path);
    frame();
    requests[3].finish("Replacement snippet");
    await Promise.resolve();
    frame();
    expect(body()).toBe("Replacement snippet");
    mgr.destroy();
  });

  it.each(["success", "failure"])("ignores late %s after rename and old-path reuse", async result => {
    const { mgr, target, node, nodes, file, files, requests, body, frame } = setup();
    mgr.sync();
    const old = target.path;
    target.path = "renamed.md";
    files.set(target.path, target);
    const replacement = { ...node, id: "2", nodeEl: new El(), file: file(old) };
    nodes.set(replacement.id, replacement);
    mgr.scheduleRefresh(old, target.path);
    frame();
    requests[1].finish("Renamed note");
    if (result === "success") requests[0].finish("Old note");
    else requests[0].fail();
    await Promise.resolve();
    await Promise.resolve();
    mgr.sync();
    expect(requests).toHaveLength(3);
    requests[2].finish("New note");
    await Promise.resolve();
    frame();
    expect(body()).toBe("Renamed note");
    expect(body(replacement)).toBe("New note");
    mgr.destroy();
  });

  it("discards a deleted file's late result and cancels queued and in-flight updates on destroy", async () => {
    const { mgr, target, node, file, files, requests, body, frame, frames } = setup();
    mgr.sync();
    files.delete(target.path);
    mgr.scheduleRefresh(target.path);
    frame();
    expect(requests).toHaveLength(1);
    expect(node.nodeEl.querySelector(".cp-summary-overlay")).toBeUndefined();
    const fresh = file(target.path);
    mgr.sync();
    expect(node.file).toBe(target);
    expect(requests[1].file).toBe(fresh);
    requests[1].finish("New file");
    requests[0].finish("Deleted file");
    await Promise.resolve();
    frame();
    expect(body()).toBe("New file");
    mgr.scheduleRefresh(target.path);
    frame();
    mgr.scheduleRefresh();
    mgr.destroy();
    requests[2].finish("Too late");
    await Promise.resolve();
    expect(frames.size).toBe(0);
  });

  it("retries if the file changes while reading, even before a metadata event", async () => {
    const { mgr, target, requests, frame, body } = setup();
    mgr.sync();
    target.stat.mtime++;
    requests[0].finish("Outdated");
    await Promise.resolve();
    frame();
    expect(body()).toBe("—");
    requests[1].finish("Fresh");
    await Promise.resolve();
    frame();
    expect(body()).toBe("Fresh");
    mgr.destroy();
  });

  it("releases a failed read without scheduling an immediate retry", async () => {
    const { mgr, requests, frames } = setup();
    mgr.sync();
    requests[0].fail();
    await Promise.resolve();
    await Promise.resolve();
    expect(frames.size).toBe(0);
    mgr.sync();
    expect(requests).toHaveLength(2);
    mgr.destroy();
    requests[1].finish("After destroy");
    await Promise.resolve();
    expect(frames.size).toBe(0);
  });

  it("supports custom bound fields, in-place writeback, title-only, and global cache invalidation", async () => {
    const { mgr, settings, fm, node, requests, body, frame, processFrontMatter } = fixture();
    vi.stubGlobal("window", { setTimeout: vi.fn() });
    try {
      fm.summary = "Summary text";
      fm.description = "Desc text";
      settings.summaryFieldPreset = "description";
      mgr.sync();
      expect(body()).toBe("Desc text");
      expect(requests).toHaveLength(0);

      // Edit writes back to `description`, not `summary`
      node.nodeEl.querySelector(".cp-summary-icon-btn")!.click();
      const area = node.nodeEl.querySelector(".cp-summary-textarea")!;
      expect(area.value).toBe("Desc text");
      area.value = "Updated desc";
      node.nodeEl.querySelector(".is-primary")!.click();
      expect(processFrontMatter).toHaveBeenCalledTimes(1);
      const writtenFm: Record<string, unknown> = { ...fm };
      processFrontMatter.mock.calls[0][1](writtenFm);
      expect(writtenFm.description).toBe("Updated desc");
      expect(writtenFm.summary).toBe("Summary text");
      await Promise.resolve();
      await Promise.resolve();

      // Array frontmatter property renders read-only (edit button hidden, expand button kept)
      fm.tags = ["alpha", "beta"];
      settings.summaryFieldPreset = "custom";
      settings.summaryCustomFields = "tags";
      mgr.sync();
      expect(body()).toBe("alpha · beta");
      const iconBtns = node.nodeEl.querySelectorAll(".cp-summary-icon-btn");
      expect(iconBtns).toHaveLength(1);
      expect(iconBtns[0].attr["aria-label"]).toBe("Full note view");

      // Empty fallback skips body reads completely
      settings.summaryFieldPreset = "tldr";
      settings.summaryFallback = "empty";
      mgr.sync();
      expect(body()).toBe("—");
      expect(requests).toHaveLength(0);

      // Switching to body mode reads first paragraph; changing settingsSig automatically invalidates snippet cache
      settings.summarySource = "body";
      mgr.sync();
      expect(requests).toHaveLength(1);
      requests[0].finish("---\nsummary: ignored\n---\n# Title\n\nPure first paragraph.\n\n## TL;DR\nFrom heading.");
      await Promise.resolve();
      frame();
      expect(body()).toBe("Pure first paragraph.");

      // Switch to heading mode (including semicolon in TL;DR) and re-read automatically via settingsSig
      settings.summarySource = "heading";
      settings.summaryHeadingNames = "TL;DR";
      mgr.sync();
      expect(requests).toHaveLength(2);
      requests[1].finish("---\nsummary: ignored\n---\n# Title\n\nPure first paragraph.\n\n## TL;DR\nFrom heading.");
      await Promise.resolve();
      frame();
      expect(body()).toBe("From heading.");

      // Title-only mode hides body and skips reads
      settings.summarySource = "title-only";
      mgr.sync();
      expect(body()).toBeUndefined();
      expect(node.nodeEl.querySelector(".cp-summary-overlay")?.cls).toContain("is-title-only");
      expect(requests).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
      mgr.destroy();
    }
  });
});
