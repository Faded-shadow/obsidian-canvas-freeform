import { createLifecycleScope } from "../src/core/lifecycle-scope";
import { describe, expect, it, vi } from "vitest";

const notices: string[] = [];

vi.mock("obsidian", () => {
  class MockTFile {
    path: string;
    basename: string;
    extension: string;
    stat = { mtime: 1 };
    constructor(path: string) {
      this.path = path;
      const file = path.split("/").pop() ?? path;
      const dot = file.lastIndexOf(".");
      this.basename = dot >= 0 ? file.slice(0, dot) : file;
      this.extension = dot >= 0 ? file.slice(dot + 1) : "";
    }
  }
  return {
    addIcon: vi.fn(),
    arrayBufferToBase64: () => "",
    getIcon: () => true,
    getLanguage: () => "zh",
    normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, ""),
    setIcon: vi.fn(),
    FuzzySuggestModal: class {},
    Modal: class {},
    Notice: class {
      constructor(msg: string) {
        notices.push(msg);
      }
    },
    Plugin: class {
      app: unknown;
      constructor(app?: unknown) {
        this.app = app;
      }
    },
    PluginSettingTab: class {},
    Setting: class {},
    TFile: MockTFile,
  };
});

import { TFile, type App } from "obsidian";
import { patchEdgePrototype, clearDecorations } from "../src/decorations";
import { MainToolbar } from "../src/ui/main-toolbar";
import { NodeCreator } from "../src/ui/node-creator";
import type { Canvas, CanvasEdge, CanvasNode } from "../src/canvas-types";
import CanvasFreeformPlugin from "../src/main";
import { strokesToSvg } from "../src/core/drawing";
import { DrawMode } from "../src/ui/draw-mode";
import { Controller } from "../src/controller";
import { DEFAULT_SETTINGS } from "../src/core/state-model";
import type { CanvasFreeformHost } from "../src/plugin-contract";
import { exportCanvas } from "../src/ui/export";
import { KeyboardShortcuts, type KeyboardHost } from "../src/ui/keyboard-shortcuts";
import { promoteTextCardToNote } from "../src/ui/structured-ops";
import { buildReverseLinkIndex } from "../src/ui/external-links";
import { SummaryCardManager } from "../src/ui/summary-cards";
import { saveNoteSummary } from "../src/ui/summary-edit-modal";
import { WheelCoalescer } from "../src/ui/wheel-coalescer";

function createFakeWin() {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  let rafSeq = 1;
  const rafs = new Map<number, (time: number) => void>();
  let timerSeq = 1;
  const timers = new Map<number, () => void>();
  return {
    listeners,
    rafs,
    timers,
    win: {
      localStorage: { getItem: () => null, setItem: () => undefined },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        listeners.get(type)?.delete(fn);
      },
      dispatch(type: string, ev: unknown = {}) {
        for (const fn of listeners.get(type) ?? []) fn(ev);
      },
      requestAnimationFrame(cb: (time: number) => void) {
        const id = rafSeq++;
        rafs.set(id, cb);
        return id;
      },
      cancelAnimationFrame(id: number) {
        rafs.delete(id);
      },
      flushRaf(time = 100) {
        for (const [id, cb] of [...rafs.entries()]) {
          rafs.delete(id);
          cb(time);
        }
      },
      setTimeout(cb: () => void) {
        const id = timerSeq++;
        timers.set(id, cb);
        return id;
      },
      clearTimeout(id: number) {
        timers.delete(id);
      },
    } as unknown as Window & {
      dispatch(type: string, ev?: unknown): void;
      flushRaf(time?: number): void;
    },
  };
}

function createFakeDomEl(): HTMLElement {
  const classes = new Set<string>();
  const children: HTMLElement[] = [];
  const el = {
    style: { setProperty: vi.fn(), getPropertyValue: () => "" },
    dataset: {},
    addClass: (... names: string[]) => names.forEach((n) => classes.add(n)),
    removeClass: (...names: string[]) => names.forEach((n) => classes.delete(n)),
    toggleClass: (name: string, on?: boolean) => {
      const next = on ?? !classes.has(name);
      if (next) classes.add(name);
      else classes.delete(name);
    },
    hasClass: (name: string) => classes.has(name),
    createDiv: () => {
      const c = createFakeDomEl();
      children.push(c);
      return c;
    },
    createSpan: () => {
      const c = createFakeDomEl();
      children.push(c);
      return c;
    },
    createEl: () => {
      const c = createFakeDomEl();
      children.push(c);
      return c;
    },
    querySelector: () => null,
    empty: () => {
      children.length = 0;
    },
    remove: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  } as unknown as HTMLElement;
  return el;
}

describe("Wave 2: reverse backlink index & O(N + degree) lookup", () => {
  it("indexes incoming links once and excludes self-references", () => {
    const idx = buildReverseLinkIndex({
      "Notes/A.md": { "Notes/A.md": 1, "Notes/Target.md": 2 },
      "Notes/B.md": { "Notes/Target.md": 1, "Notes/Other.md": 1 },
      "Notes/Empty.md": undefined,
    });
    expect([...(idx.get("Notes/Target.md") ?? [])].sort()).toEqual(["Notes/A.md", "Notes/B.md"]);
    expect(idx.has("Notes/A.md")).toBe(false);
  });

  it("reuses the reverse index across all cards in a metadata revision and rebuilds on invalidation", () => {
    const f1 = new (TFile as unknown as new (p: string) => TFile)("Board/Card1.md");
    const f2 = new (TFile as unknown as new (p: string) => TFile)("Board/Card2.md");
    const ext = new (TFile as unknown as new (p: string) => TFile)("Vault/Parent.md");
    const files = new Map<string, TFile>([[f1.path, f1], [f2.path, f2], [ext.path, ext]]);

    let resolvedReads = 0;
    const rawLinks: Record<string, Record<string, number>> = {
      "Vault/Parent.md": { "Board/Card1.md": 1, "Board/Card2.md": 1 },
    };
    const app = {
      vault: {
        getAbstractFileByPath: (p: string) => files.get(p) ?? null,
        cachedRead: vi.fn(async () => "snippet"),
      },
      metadataCache: {
        getFileCache: () => ({ frontmatter: { summary: "S" } }),
        getFirstLinkpathDest: (target: string) => files.get(target) ?? null,
        get resolvedLinks() {
          resolvedReads++;
          return rawLinks;
        },
      },
    } as unknown as App;

    const root = Object.assign(createFakeDomEl(), {
      doc: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
      win: { requestAnimationFrame: () => 1, cancelAnimationFrame: vi.fn() },
    }) as unknown as HTMLElement;

    const n1 = { id: "n1", file: f1, color: "", height: 200, unknownData: {}, nodeEl: createFakeDomEl() } as unknown as CanvasNode;
    const n2 = { id: "n2", file: f2, color: "", height: 200, unknownData: {}, nodeEl: createFakeDomEl() } as unknown as CanvasNode;
    const canvas = { nodes: new Map([["n1", n1], ["n2", n2]]) } as unknown as Canvas;
    const host = {
      app,
      settings: { ...DEFAULT_SETTINGS, summaryCardMode: true, showExternalLinksBadge: true },
      hasSpatialAtlas: () => false,
    } as unknown as CanvasFreeformHost;

    const mgr = new SummaryCardManager(host, canvas, root);
    mgr.sync();
    // 2 cards read outgoing links + 1 shared reverse-index build = 3 accesses total (no O(N*M) rescans on subsequent syncs).
    const firstSyncReads = resolvedReads;
    mgr.sync();
    expect(resolvedReads).toBe(firstSyncReads);

    mgr.bumpMetadataVersion("Vault/Parent.md");
    mgr.sync();
    expect(resolvedReads).toBeGreaterThan(firstSyncReads);
    mgr.destroy();
  });
});

describe("Wave 2: error resilience & user data safety", () => {
  it("catches malformed frontmatter errors in saveNoteSummary and notifies user without throwing", async () => {
    notices.length = 0;
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const app = {
      fileManager: {
        processFrontMatter: vi.fn(async () => {
          throw new Error("YAML parse error");
        }),
      },
    } as unknown as App;
    const file = new (TFile as unknown as new (p: string) => TFile)("Notes/Broken.md");

    const res = await saveNoteSummary(app, file, "新的说明");
    expect(res).toBeNull();
    expect(notices.length).toBe(1);
    consoleSpy.mockRestore();
  });

  it("handles vault write failures gracefully in exportCanvas and promoteTextCardToNote", async () => {
    notices.length = 0;
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const app = {
      vault: {
        getAbstractFileByPath: () => null,
        adapter: { exists: async () => false },
        create: vi.fn(async () => {
          throw new Error("Disk full");
        }),
      },
      fileManager: {
        getNewFileParent: () => ({ path: "Notes" }),
      },
    } as unknown as App;

    const canvas = {
      readonly: false,
      view: { file: { path: "Board.canvas" } },
      getData: () => ({ nodes: [{ id: "a", type: "text", text: "Hi", x: 0, y: 0, width: 100, height: 60 }], edges: [] }),
      edges: new Map(),
    } as unknown as Canvas;
    const textNode = {
      id: "a",
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      color: "",
      text: "# Title\nbody",
      getData: () => ({ type: "text" }),
    } as unknown as CanvasNode;

    Object.assign(canvas, { nodes: new Map([[textNode.id, textNode]]) });
    expect(await exportCanvas(app, canvas, "svg")).toBeNull();
    expect(await promoteTextCardToNote(app, canvas, "Board.canvas", textNode)).toBeNull();
    expect(notices.length).toBe(2);
    consoleSpy.mockRestore();
  });

  it("returns false instead of throwing when applyCanvasPatch receives malformed JSON", async () => {
    const plugin = new CanvasFreeformPlugin({
      vault: { getAbstractFileByPath: () => null },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App, {} as never);

    expect(await plugin.applyCanvasPatch("Test.canvas", "{not-valid-json")).toBe(false);
    expect(await plugin.applyCanvasPatch("Test.canvas", JSON.stringify({ nodes: "bad" }))).toBe(false);
  });
});

describe("Optional Spatial Atlas integration", () => {
  it.each([
    { installed: false, file: true, handled: false },
    { installed: true, file: false, handled: false },
    { installed: true, file: true, handled: true },
  ])("handles Alt+ArrowLeft only with Atlas and a file ($installed, $file)", ({ installed, file, handled }) => {
    const g = globalThis as unknown as { Element?: unknown };
    g.Element ??= class {};
    const { win } = createFakeWin();
    const revealInSpatialAtlas = vi.fn();
    const controller = Object.assign(Object.create(Controller.prototype) as Controller, {
      canvas: { nodes: new Map(), wrapperEl: { closest: () => ({}) } },
      view: { file: file ? { path: "board.canvas" } : null },
      plugin: { hasSpatialAtlas: () => installed, revealInSpatialAtlas },
      setSpacePan: vi.fn(),
      setXCutHeld: vi.fn(),
    });
    const keyboard = new KeyboardShortcuts(controller, win, vi.fn());
    const event = { key: "ArrowLeft", altKey: true, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    win.dispatch("keydown", event);
    keyboard.destroy();
    expect(event.preventDefault).toHaveBeenCalledTimes(Number(handled));
    expect(event.stopPropagation).toHaveBeenCalledTimes(Number(handled));
    expect(revealInSpatialAtlas).toHaveBeenCalledTimes(Number(handled));
    if (handled) expect(revealInSpatialAtlas).toHaveBeenCalledWith("board.canvas");
  });

  it.each([false, true])("registers return-to-atlas based on availability at layout ready (%s)", async (installed) => {
    const onLayoutReady = vi.fn<(callback: () => void) => void>();
    const app = {
      workspace: { on: vi.fn(), onLayoutReady, getLeavesOfType: () => [] },
      vault: { on: vi.fn() },
      metadataCache: { on: vi.fn() },
    };
    const commands: string[] = [];
    const plugin = new CanvasFreeformPlugin(app as unknown as App, {} as never);
    Object.assign(plugin, {
      loadData: vi.fn(),
      addSettingTab: vi.fn(),
      registerEvent: vi.fn(),
      addCommand: ({ id }: { id: string }) => commands.push(id),
    });
    const available = vi.spyOn(plugin, "hasSpatialAtlas").mockReturnValue(!installed);
    await plugin.onload();
    expect(commands).not.toContain("return-to-atlas");
    available.mockReturnValue(installed);
    onLayoutReady.mock.calls[0][0]();
    expect(commands.filter((id) => id === "return-to-atlas")).toHaveLength(Number(installed));
  });

  it("registers return-to-atlas and syncs controllers when Spatial Atlas enables the adapter later", async () => {
    const workspaceListeners = new Map<string, () => void>();
    const onLayoutReady = vi.fn<(callback: () => void) => void>();
    const app = {
      workspace: {
        on: vi.fn((name: string, cb: () => void) => { workspaceListeners.set(name, cb); return {}; }),
        onLayoutReady,
        getLeavesOfType: () => [],
      },
      vault: { on: vi.fn() },
      metadataCache: { on: vi.fn() },
    };
    const commands: string[] = [];
    const plugin = new CanvasFreeformPlugin(app as unknown as App, {} as never);
    Object.assign(plugin, {
      loadData: vi.fn(),
      addSettingTab: vi.fn(),
      registerEvent: vi.fn(),
      addCommand: ({ id }: { id: string }) => commands.push(id),
    });
    const syncAtlasAvailability = vi.fn();
    vi.spyOn(plugin, "forEachController").mockImplementation((fn) => fn({ syncAtlasAvailability } as unknown as Controller));
    const available = vi.spyOn(plugin, "hasSpatialAtlas").mockReturnValue(false);
    await plugin.onload();
    onLayoutReady.mock.calls[0][0]();
    expect(commands).not.toContain("return-to-atlas");

    const onProvidersChanged = workspaceListeners.get("spatial-atlas:providers-changed");
    expect(onProvidersChanged).toBeTypeOf("function");

    available.mockReturnValue(true);
    onProvidersChanged!();
    onProvidersChanged!();
    expect(commands.filter((id) => id === "return-to-atlas")).toHaveLength(1);
    expect(syncAtlasAvailability).toHaveBeenCalledTimes(2);
  });
});

describe("Wave 2: authoritative keyboard/modifier state & physical Ctrl wheel tracking", () => {
  it("delegates spacePan and xCutHeld to KeyboardHost and clears them on blur and destroy", () => {
    const g = globalThis as unknown as { Element?: unknown };
    g.Element ??= class {};
    const { win } = createFakeWin();
    let space = false;
    let xCut = false;
    const host: KeyboardHost = {
      canvas: {
        readonly: false,
        nodes: new Map(),
        selection: new Set(),
        wrapperEl: { closest: () => ({}) } as unknown as HTMLElement,
      } as unknown as Canvas,
      setTool: vi.fn(),
      toggleLayoutLock: vi.fn(),
      isSpacePan: () => space,
      setSpacePan: (on) => { space = on; },
      isXCutHeld: () => xCut,
      setXCutHeld: (on) => { xCut = on; },
      onReturnToAtlas: vi.fn(),
      onZoomToFit: vi.fn(),
      onZoomToSelection: vi.fn(),
      onZoom100: vi.fn(),
      onStepZoom: vi.fn(),
      onNudgeSelection: vi.fn(),
      onOpenSearch: vi.fn(),
      onEscape: () => false,
    };

    const kb = new KeyboardShortcuts(host, win, () => undefined);
    win.dispatch("keydown", { code: "Space", key: " ", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, preventDefault: vi.fn() });
    win.dispatch("keydown", { code: "KeyX", key: "x", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, preventDefault: vi.fn() });
    expect(space).toBe(true);
    expect(xCut).toBe(true);

    win.dispatch("blur");
    expect(space).toBe(false);
    expect(xCut).toBe(false);

    win.dispatch("keydown", { code: "KeyX", key: "x", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, preventDefault: vi.fn() });
    expect(xCut).toBe(true);
    kb.destroy();
    expect(xCut).toBe(false);
  });

  it("distinguishes physical Control+wheel zoom from synthesized trackpad pinch ctrlKey", () => {
    const makeEnv = () => {
      const env = createFakeWin();
      let appliedScale = 1;
      const canvas = {
        x: 0,
        y: 0,
        scale: 1,
        wrapperEl: {
          clientWidth: 800,
          clientHeight: 600,
          getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect,
        },
        setViewport: (_x: number, _y: number, zoom: number) => {
          appliedScale = 2 ** zoom;
        },
      } as unknown as Canvas;
      const wc = new WheelCoalescer({ canvas, wheelMode: () => "trackpad" }, env.win);
      return { env, wc, getScale: () => appliedScale };
    };

    // Trackpad pinch (ctrlKey=true without physical Control keydown): -2 dyCss -> exp(0.02)
    const pinchEnv = makeEnv();
    pinchEnv.wc.handleWheel({ deltaX: 0, deltaY: -2, deltaMode: 0, ctrlKey: true, metaKey: false, shiftKey: false, clientX: 400, clientY: 300, timeStamp: 10 } as WheelEvent, false);
    pinchEnv.env.win.flushRaf(16);

    // Physical Ctrl+wheel (ControlLeft keydown before wheel): -2 dyCss -> gentler exp(0.005)
    const ctrlEnv = makeEnv();
    ctrlEnv.env.win.dispatch("keydown", { key: "Control", code: "ControlLeft" });
    ctrlEnv.wc.handleWheel({ deltaX: 0, deltaY: -2, deltaMode: 0, ctrlKey: true, metaKey: false, shiftKey: false, clientX: 400, clientY: 300, timeStamp: 10 } as WheelEvent, false);
    ctrlEnv.env.win.flushRaf(16);

    expect(pinchEnv.getScale()).toBeCloseTo(Math.exp(0.02), 5);
    expect(ctrlEnv.getScale()).toBeCloseTo(Math.exp(0.005), 5);
    pinchEnv.wc.destroy();
    ctrlEnv.wc.destroy();
  });
});

describe("canvas bridge writes", () => {
  const geometry = { x: 0, y: 0, width: 240, height: 160 };
  const payload = { nodes: [{ ...geometry, type: "text", text: "", id: "new" }], edges: [] };
  const patch = JSON.stringify(payload);
  function fixture(raw: string, canvas?: unknown) {
    const file = new (TFile as unknown as new (path: string) => TFile)("Board.CANVAS");
    const vault = {
      getAbstractFileByPath: vi.fn(() => file),
      process: vi.fn(async (target: TFile, transform: (text: string) => string) => {
        expect(target).toBe(file);
        raw = transform(raw);
        return raw;
      }),
    };
    const app = { vault, workspace: { getLeavesOfType: () => canvas ? [{ view: { file, canvas } }] : [] } };
    const plugin = new CanvasFreeformPlugin(app as unknown as App, {} as never);
    return { plugin, vault, read: () => raw };
  }

  it("rejects other extensions and invalid patches before touching the vault", async () => {
    const { plugin, vault } = fixture("{}");
    expect(await plugin.appendNodesToCanvas("Board.canvas.md", payload)).toBe(false);
    expect(await plugin.appendNodesToCanvas("Board.CANVAS", { nodes: [{ type: "file" }] })).toBe(false);
    expect(await plugin.applyCanvasPatch("Board.md", patch)).toBe(false);
    expect(await plugin.applyCanvasPatch("Board.CANVAS", "{")).toBe(false);
    expect(vault.getAbstractFileByPath).not.toHaveBeenCalled();
    expect(vault.process).not.toHaveBeenCalled();
  });

  it.each([
    "", "\t\r\n", "{", "null", "42", "[]", " ", '{"nodes":[null]}', '{"edges":{}}',
    '{"nodes":[{"id":"a"}]}', '{"edges":[{"id":"e"}]}',
    JSON.stringify({ nodes: [{ ...geometry, id: "a", type: "file" }] }),
    JSON.stringify({ ...payload, edges: [{ id: "e", fromNode: "new", toNode: "missing" }] }),
  ])("leaves invalid existing data untouched (%s)", async raw => {
    const { plugin, read } = fixture(raw);
    expect(await plugin.appendNodesToCanvas("Board.CANVAS", payload, { focus: false })).toBe(false);
    expect(await plugin.applyCanvasPatch("Board.CANVAS", patch)).toBe(false);
    expect(read()).toBe(raw);
  });

  it("rejects incomplete replacements before writing or importing live data", async () => {
    const raw = JSON.stringify({ nodes: [{ ...payload.nodes[0], text: "keep me" }], edges: [] });
    const canvas = { importData: vi.fn() };
    const { plugin, vault, read } = fixture(raw, canvas);
    for (const invalid of [
      { nodes: [{ id: "new" }], edges: [] },
      { nodes: [{ ...geometry, id: "new", type: "text" }], edges: [] },
      { ...payload, edges: [{ id: "e", fromNode: "new", toNode: "missing" }] },
    ]) {
      expect(await plugin.applyCanvasPatch("Board.CANVAS", JSON.stringify(invalid))).toBe(false);
      expect(read()).toBe(raw);
    }
    expect(vault.process).not.toHaveBeenCalled();
    expect(canvas.importData).not.toHaveBeenCalled();
  });

  it("initializes only a missing canvas with the incoming nodes", async () => {
    const create = vi.fn(async (path: string, _raw: string) => ({ path }));
    const app = { vault: { getAbstractFileByPath: () => null, create }, workspace: { getLeavesOfType: () => [] } };
    const plugin = new CanvasFreeformPlugin(app as unknown as App, {} as never);
    expect(await plugin.appendNodesToCanvas("New.canvas", payload, { focus: false })).toBe(true);
    expect(create).toHaveBeenCalledOnce();
    expect(JSON.parse(create.mock.calls[0][1])).toMatchObject(payload);
  });

  it.each([false, true])("retains omitted node and edge extensions in replacements (open: %s)", async open => {
    const canvas = {
      nodes: new Map([["n", { nodeEl: createFakeDomEl(), unknownData: { liveCard: true } }]]),
      edges: new Map([["e", { unknownData: { liveEdge: 0 } }]]),
      importData: vi.fn(),
    };
    const { plugin, read } = fixture(JSON.stringify({
      nodes: [{ ...geometry, id: "n", type: "text", text: "old", color: "1", plugin: { a: 2 }, cpLocked: true },
        { ...geometry, id: "gone", type: "group" }],
      edges: [{ id: "e", fromNode: "n", toNode: "gone", label: "clear", cpPath: "elbow", custom: 1 },
        { id: "gone-edge", fromNode: "gone", toNode: "n" }],
    }), open ? canvas : undefined);
    vi.spyOn(plugin, "ensureEdgePatch").mockImplementation(() => {});
    const nodes = [{ ...geometry, id: "n", type: "text", text: "new", cpLocked: false }, { ...geometry, id: "b", type: "text", text: "" }];
    const edges = [{ id: "e", fromNode: "n", toNode: "b", custom: 2 }];
    expect(await plugin.applyCanvasPatch("Board.CANVAS", JSON.stringify({ nodes, edges }))).toBe(true);
    const expected = {
      nodes: [{ ...nodes[0], plugin: { a: 2 }, ...(open ? { liveCard: true } : {}) }, nodes[1]],
      edges: [{ ...edges[0], cpPath: "elbow", ...(open ? { liveEdge: 0 } : {}) }],
    };
    expect(JSON.parse(read())).toEqual(expected);
    if (open) expect(canvas.importData).toHaveBeenCalledWith(expected, true);
  });

  it("imports the full merged document after both append and patch", async () => {
    const canvas = { nodes: new Map(), edges: new Map(), importData: vi.fn() };
    const original = { ...geometry, type: "group", id: "old" };
    const { plugin, read } = fixture(JSON.stringify({ vendor: 1, nodes: [original], edges: [] }), canvas);
    const path = "Board.CANVAS";
    expect(await plugin.appendNodesToCanvas(path, { ...payload, added: { active: false } }, { focus: false })).toBe(true);
    const appended = JSON.parse(read());
    expect(appended).toMatchObject({ vendor: 1, added: { active: false }, nodes: [original, { id: "new" }] });
    expect(canvas.importData).toHaveBeenNthCalledWith(1, appended, true);
    expect(await plugin.applyCanvasPatch(path, JSON.stringify({ ...payload, patched: [0] }))).toBe(true);
    const patched = JSON.parse(read());
    expect(patched).toEqual({ ...payload, vendor: 1, added: { active: false }, patched: [0] });
    expect(canvas.importData).toHaveBeenNthCalledWith(2, patched, true);
  });

  it("uses atomic transforms and retains extension fields across append and replacement", async () => {
    const extra = { extension: { tags: ["a"] } };
    const { plugin, vault, read } = fixture(JSON.stringify({ ...extra, nodes: [{ ...geometry, type: "group", id: "old" }] }));
    expect(await plugin.appendNodesToCanvas("Board.CANVAS", payload, { focus: false })).toBe(true);
    expect(JSON.parse(read())).toMatchObject({ ...extra, nodes: [{ id: "old" }, { id: "new" }] });
    expect(await plugin.applyCanvasPatch("Board.CANVAS", patch)).toBe(true);
    expect(JSON.parse(read())).toEqual({ ...extra, ...payload });
    expect(vault.process).toHaveBeenCalledTimes(2);
  });
});

describe("native canvas lifecycle", () => {
  it.each([true, false])("revokes the edge patch safely (remove later plugin first: %s)", laterFirst => {
    const original = vi.fn();
    const proto: { updatePath(this: CanvasEdge): void } = { updatePath: original };
    const uninstall = patchEdgePrototype(proto);
    const wrapped = proto.updatePath;
    const later = vi.fn(function (this: CanvasEdge) { wrapped.call(this); });
    proto.updatePath = later;
    const inspect = vi.fn();
    const edge = { get unknownData() { return inspect(); } } as unknown as CanvasEdge;
    proto.updatePath.call(edge);
    expect(inspect).toHaveBeenCalledOnce();
    if (laterFirst) proto.updatePath = wrapped;
    uninstall();
    expect(proto.updatePath).toBe(laterFirst ? original : later);
    proto.updatePath.call(edge);
    expect(later).toHaveBeenCalledTimes(laterFirst ? 1 : 2);
    expect(original).toHaveBeenCalledTimes(2);
    expect(inspect).toHaveBeenCalledOnce();
  });

  it("removes injected shapes and classes while retaining native classes", () => {
    const nodeEl = createFakeDomEl();
    nodeEl.dataset.cpShape = "rect";
    nodeEl.addClass("canvas-node", "cp-sticky", "cp-locked");
    const remove = vi.fn();
    Object.assign(nodeEl, { querySelector: (sel: string) => sel === ":scope > .cp-shape" ? { remove } : null });
    clearDecorations({ nodes: new Map([["n", { nodeEl }]]) } as unknown as Canvas);
    expect(remove).toHaveBeenCalledOnce();
    expect(nodeEl.dataset.cpShape).toBeUndefined();
    expect(nodeEl.hasClass("cp-sticky")).toBe(false);
    expect(nodeEl.hasClass("cp-locked")).toBe(false);
    expect(nodeEl.hasClass("canvas-node")).toBe(true);
  });

  it.each([0, 1])("cancels deferred editing after %i frames", frames => {
    const { win, rafs } = createFakeWin();
    const root = Object.assign(createFakeDomEl(), { win, createEl: () => ({ hide: vi.fn(), addEventListener: vi.fn(), remove: vi.fn() }) });
    const node = { id: "n", startEditing: vi.fn() } as unknown as CanvasNode;
    const canvas = { selectOnly: vi.fn(), nodes: new Map([[node.id, node]]), selection: new Set([node]) };
    const creator = new NodeCreator({} as App, canvas as unknown as Canvas, {} as never, root);
    creator.editSoon(node);
    if (frames) win.flushRaf();
    expect(rafs.size).toBe(1);
    creator.destroy();
    expect(rafs.size).toBe(0);
    win.flushRaf();
    expect(node.startEditing).not.toHaveBeenCalled();
  });

  it.each(["visible", "hidden"])("lays out a %s navbar without checkVisibility", visibility => {
    const nav = {
      isConnected: true, offsetHeight: 40, win: { getComputedStyle: () => ({ visibility }) },
      getBoundingClientRect: () => ({ top: 460, bottom: 500 }),
    };
    const root = Object.assign(createFakeDomEl(), {
      doc: { querySelector: () => nav },
      getBoundingClientRect: () => ({ width: 360, height: 500, top: 0, bottom: 500 }),
    });
    MainToolbar.prototype.layoutChrome.call({ host: { root } } as unknown as MainToolbar);
    expect(root.style.setProperty).toHaveBeenCalledWith("--cp-bottom", visibility === "visible" ? "50px" : "14px");
  });
});

it("promotes the complete title and preserves card and connector extensions in both directions", async () => {
  const create = vi.fn(async (_path: string, _content: string) => ({ basename: "Title" }));
  const app = {
    fileManager: { getNewFileParent: () => ({ path: "/" }) },
    vault: { create, getAbstractFileByPath: () => null },
  } as unknown as App;
  const text = "Question: why?\nDetails";
  const node = {
    id: "old", text, getData: () => ({ id: "old", text, type: "text" }), width: 300, height: 200,
    unknownData: { text, cpLocked: true, extension: { active: false } },
  } as unknown as CanvasNode;
  const card = { id: "old" };
  const other = { id: "other" };
  const nodes = new Map<string, unknown>([[node.id, node]]);
  const canvas = {
    nodes,
    edges: new Map([
      ["in", { from: { node: other }, to: { node }, unknownData: { custom: { v: 1 }, cpPath: "elbow" },
        getData: () => ({ id: "in", fromNode: "other", toNode: "old" }) }],
      ["out", { from: { node }, to: { node: other }, unknownData: { hidden: false, weight: 0 },
        getData: () => ({ id: "out", fromNode: "old", toNode: "other" }) }],
    ]),
    importData: vi.fn(() => nodes.set(card.id, card)), removeNode: () => nodes.delete(node.id),
    selectOnly: vi.fn(), requestSave: vi.fn(),
  };
  expect(await promoteTextCardToNote(app, canvas as unknown as Canvas, "Board.canvas", node)).toBe(card);
  expect(create.mock.calls[0][1]).toContain(text);
  expect(canvas.importData).toHaveBeenCalledWith({
    nodes: [{ id: "old", type: "file", file: create.mock.calls[0][0], cpLocked: true, extension: { active: false } }],
    edges: [
      { id: "in", fromNode: "other", toNode: "old", custom: { v: 1 }, cpPath: "elbow" },
      { id: "out", fromNode: "old", toNode: "other", hidden: false, weight: 0 },
    ],
  });
});

it("stops a multi-file import during a binary write without placing or selecting more cards", async () => {
  const input = {
    files: ["a", "b", "c"].map(name => ({ name, arrayBuffer: async () => new ArrayBuffer(1) })),
    hide: vi.fn(), remove: vi.fn(), addEventListener: vi.fn(),
  };
  const canvas = { nodes: new Map(), createFileNode: vi.fn(() => ({})), requestSave: vi.fn(), selectOnly: vi.fn() };
  const createBinary = vi.fn(async (path: string) => {
    if (path === "b") creator.destroy();
    return { extension: "png" };
  });
  const app = { fileManager: { getAvailablePathForAttachment: async (name: string) => name }, vault: { createBinary } };
  const creator = new NodeCreator(app as unknown as App, canvas as unknown as Canvas, {} as never,
    { createEl: () => input } as unknown as HTMLElement);
  await creator["importFromDevice"]();
  expect(createBinary).toHaveBeenCalledTimes(2);
  expect(canvas.createFileNode).toHaveBeenCalledOnce();
  expect(canvas.requestSave).not.toHaveBeenCalled();
  expect(canvas.selectOnly).not.toHaveBeenCalled();
});

describe("drawing attachment safety", () => {
  const svg = strokesToSvg([{ tool: "pen", color: "#000", width: 2, points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] }])!.svg;

  function fixture(extension: string) {
    function element(): HTMLElement {
      return Object.assign(createFakeDomEl(), {
        ownerDocument: { createElementNS: element },
        createEl: element, createDiv: element, appendChild: vi.fn(), setAttr: vi.fn(), setAttribute: vi.fn(),
        getBoundingClientRect: () => ({ top: 0, left: 0, width: 100, height: 100 }),
      });
    }
    const file = new (TFile as unknown as new (path: string) => TFile)("Attachment." + extension);
    const node = {
      id: "a", x: 0, y: 0, width: 100, height: 100, file, nodeEl: element(),
      unknownData: { cpDrawing: true }, getData: () => ({ type: "file" }),
    } as unknown as CanvasNode;
    const vault = { read: vi.fn(async () => svg), modify: vi.fn() };
    const openFile = vi.fn();
    const canvas = { nodes: new Map([[node.id, node]]), wrapperEl: element(), deselectAll: vi.fn() };
    const root = Object.assign(element(), { win: createFakeWin().win });
    const controller = Object.create(Controller.prototype) as Controller;
    Object.assign(controller, {
      scope: createLifecycleScope(),
      app: { vault, workspace: { getLeaf: () => ({ openFile }) } },
      canvas, root, view: { contentEl: element() }, plugin: { settings: DEFAULT_SETTINGS },
      selectionBar: { closePopover: vi.fn(), destroy: vi.fn() },
    });
    return { controller, file, node, vault, canvas, root, openFile };
  }

  it("opens a mislabelled PDF normally and rejects direct drawing loads", async () => {
    const { controller, file, node, vault, openFile } = fixture("pdf");
    controller.onNodeActivate(node);
    expect(openFile).toHaveBeenCalledWith(file);
    await controller.enterDraw(node);
    expect(controller.isDrawing).toBe(false);
    const draw = new DrawMode(controller);
    expect(await draw.load(node, file)).toBe(false);
    expect(vault.read).not.toHaveBeenCalled();
    draw.destroy();
  });

  it("accepts uppercase SVG but refuses to overwrite a renamed attachment", async () => {
    const { controller, file, node, vault } = fixture("SVG");
    const draw = new DrawMode(controller);
    expect(await draw.load(node, file)).toBe(true);
    file.extension = "md";
    await expect(draw.commit()).rejects.toThrow("SVG");
    expect(vault.modify).not.toHaveBeenCalled();
    draw.destroy();
    expect(node.nodeEl.hasClass("cp-hidden")).toBe(false);
  });

  it("does not resize, save or dismiss the drawing UI after teardown during modify", async () => {
    const { controller, canvas, node, vault, root } = fixture("svg");
    const moveAndResize = vi.fn(), requestSave = vi.fn();
    Object.assign(node, { moveAndResize });
    Object.assign(canvas, { requestSave });
    await controller.enterDraw(node);
    let finish!: () => void;
    vault.modify.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const saving = controller.exitDraw(true);
    expect(vault.modify).toHaveBeenCalledOnce();
    controller.destroy();
    const show = vi.spyOn(node.nodeEl, "removeClass");
    const dismiss = vi.spyOn(root, "removeClass");
    finish();
    await saving;
    expect(show).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
    expect(moveAndResize).not.toHaveBeenCalled();
    expect(requestSave).not.toHaveBeenCalled();
  });

  it("does not place a new SVG after teardown during create", async () => {
    const { controller, canvas, vault } = fixture("svg");
    const createFileNode = vi.fn(), requestSave = vi.fn();
    Object.assign(canvas, { view: {}, createFileNode, requestSave });
    Object.assign(controller.app, { fileManager: { getAvailablePathForAttachment: async () => "Drawing.svg" } });
    const draw = new DrawMode(controller);
    const create = vi.fn(async () => { draw.destroy(); return {}; });
    Object.assign(vault, { create });
    draw["strokes"] = [{ tool: "pen", color: "#000", width: 2, points: [{ x: 0, y: 0 }, { x: 2, y: 2 }] }];
    vi.stubGlobal("window", { moment: () => ({ format: () => "now" }) });
    try {
      await draw.commit();
      expect(create).toHaveBeenCalledOnce();
      expect(createFileNode).not.toHaveBeenCalled();
      expect(requestSave).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("aborts a pending drawing read on destroy without hiding the node or activating the layer", async () => {
    const { controller, node, vault, canvas, root } = fixture("svg");
    let resolve!: (text: string) => void;
    vault.read.mockReturnValueOnce(new Promise<string>(done => { resolve = done; }));
    const hide = vi.spyOn(node.nodeEl, "addClass");
    const pending = controller.enterDraw(node);
    expect(vault.read).toHaveBeenCalledOnce();
    controller.destroy();
    resolve(svg);
    await pending;
    expect(hide).not.toHaveBeenCalledWith("cp-hidden");
    expect(node.nodeEl.hasClass("cp-hidden")).toBe(false);
    expect(root.hasClass("is-drawing")).toBe(false);
    expect(controller.isDrawing).toBe(false);
    expect(canvas.deselectAll).not.toHaveBeenCalled();
  });
});
