import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
  getLanguage: () => "en",
  normalizePath: (p: string) => p.replace(/\\/g, "/"),
  FuzzySuggestModal: class {},
  Modal: class {},
  Notice: class {},
  Setting: class {},
  TFile: class {},
}));

import type { App } from "obsidian";
import type { Canvas, CanvasEdge, CanvasElement, CanvasNode, CanvasView } from "../src/canvas-types";
import type { Guide, Point } from "../src/core/geometry";
import {
  createGestureSession,
  EdgeCutSession,
  MarqueeSession,
  NodeDragSession,
  PanSession,
  type GestureSessionHost,
} from "../src/ui/gesture-sessions";
import { NodeCreator } from "../src/ui/node-creator";

function makeNode(id: string, x: number, y: number, w = 120, h = 60, locked = false): CanvasNode {
  const classes = new Set<string>();
  const node = {
    id,
    x,
    y,
    width: w,
    height: h,
    unknownData: locked ? { cpLocked: true } : {},
    nodeEl: {
      addClass: (c: string) => classes.add(c),
      removeClass: (c: string) => classes.delete(c),
      hasClass: (c: string) => classes.has(c),
    } as unknown as HTMLElement,
    getBBox: () => ({ minX: node.x, minY: node.y, maxX: node.x + node.width, maxY: node.y + node.height }),
    moveTo: (p: Point) => {
      node.x = p.x;
      node.y = p.y;
    },
    updateZIndex: vi.fn(),
    startEditing: vi.fn(),
  } as unknown as CanvasNode;
  return node;
}

function makeCanvas(nodes: CanvasNode[] = [], edges: CanvasEdge[] = []) {
  const selection = new Set<CanvasElement>();
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const edgeMap = new Map(edges.map((e) => [e.id, e]));
  const canvas = {
    x: 0,
    y: 0,
    scale: 1,
    zoom: 0,
    readonly: false,
    nodes: nodeMap,
    edges: edgeMap,
    selection,
    options: { snapToObjects: false, snapToGrid: false },
    wrapperEl: {
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }) as DOMRect,
    } as unknown as HTMLElement,
    setViewport: (x: number, y: number, zoom: number) => {
      canvas.x = x;
      canvas.y = y;
      canvas.zoom = zoom;
      canvas.scale = 2 ** zoom;
    },
    select: (el: CanvasElement) => selection.add(el),
    selectOnly: (el: CanvasElement) => {
      selection.clear();
      selection.add(el);
    },
    updateSelection: (fn: () => void) => fn(),
    getViewportNodes: () => [...nodeMap.values()],
    getContainingNodes: () => [],
    removeEdge: (e: CanvasEdge) => edgeMap.delete(e.id),
    requestSave: vi.fn(),
  } as unknown as Canvas;
  return canvas;
}

function makeHost(canvas: Canvas, overrides: Partial<GestureSessionHost> = {}) {
  let panning = false;
  let lastGuides: Guide[] = [];
  let marquee: { left: number; top: number; width: number; height: number } | null = null;
  let cutTrail: Point[] = [];
  let cutIds = new Set<string>();
  const host: GestureSessionHost = {
    canvas,
    tool: () => "hand",
    layoutLocked: () => false,
    handlesMouse: () => false,
    isTrackpadActive: () => false,
    setPanning: (on) => { panning = on; },
    showGuides: (g) => { lastGuides = g; },
    showMarquee: (box) => { marquee = box; },
    showCutTrail: (trail, ids) => { cutTrail = [...trail]; cutIds = new Set(ids); },
    onDismissFocus: vi.fn(),
    ...overrides,
  };
  return {
    host,
    isPanning: () => panning,
    getGuides: () => lastGuides,
    getMarquee: () => marquee,
    getCut: () => ({ trail: cutTrail, ids: cutIds }),
  };
}

describe("Wave 3: polymorphic gesture sessions", () => {
  it("PanSession translates camera and clears panning flag on end and cancel", () => {
    const canvas = makeCanvas();
    const state = makeHost(canvas);
    const session = new PanSession(state.host, { x: 400, y: 300 });
    expect(state.isPanning()).toBe(true);

    session.move({ x: 340, y: 350 });
    expect(canvas.x).toBe(60);
    expect(canvas.y).toBe(-50);

    expect(session.end(true)).toBe("done");
    expect(state.isPanning()).toBe(false);

    const s2 = new PanSession(state.host, { x: 0, y: 0 });
    expect(state.isPanning()).toBe(true);
    s2.cancel();
    expect(state.isPanning()).toBe(false);
  });

  it("NodeDragSession applies Shift axis lock, cleans .is-dragging on cancel, and rolls back trackpad micro-drags", () => {
    const n = makeNode("a", 10, 20);
    const canvas = makeCanvas([n]);
    const state = makeHost(canvas, { isTrackpadActive: () => true });

    let clock = 100;
    const drag = new NodeDragSession(state.host, [n], { x: 400, y: 300 }, 100, false, () => clock);
    expect(n.nodeEl.hasClass("is-dragging")).toBe(true);

    // Shift-locked horizontal move beyond micro-drag threshold
    drag.move({ x: 460, y: 312 }, { shiftKey: true, disableSnap: false });
    expect(n.x).toBe(70);
    expect(n.y).toBe(20);
    clock = 400;
    expect(drag.end(true)).toBe("done");
    expect(n.nodeEl.hasClass("is-dragging")).toBe(false);
    expect(canvas.requestSave).toHaveBeenCalledTimes(1);

    // Accidental trackpad micro-drag (<= 8px, <= 180ms, unselected) rolls back cleanly
    clock = 500;
    const micro = new NodeDragSession(state.host, [n], { x: 400, y: 300 }, 500, false, () => clock);
    micro.move({ x: 406, y: 302 }, { shiftKey: false, disableSnap: false });
    expect(n.x).toBe(76);
    clock = 560;
    expect(micro.end(true)).toBe("rollback-to-tap");
    expect(n.x).toBe(70);
    expect(n.y).toBe(20);
    expect(n.nodeEl.hasClass("is-dragging")).toBe(false);

    // Cancel clears .is-dragging without saving
    const aborted = new NodeDragSession(state.host, [n], { x: 400, y: 300 }, 600, true, () => clock);
    expect(n.nodeEl.hasClass("is-dragging")).toBe(true);
    aborted.cancel();
    expect(n.nodeEl.hasClass("is-dragging")).toBe(false);
  });

  it("MarqueeSession clamps to viewport, supports additive selection, and hides marquee on teardown", () => {
    const a = makeNode("a", -50, -30, 80, 50);
    const b = makeNode("b", 120, 40, 80, 50);
    const canvas = makeCanvas([a, b]);
    canvas.selectOnly(a);
    const state = makeHost(canvas);

    // Client (400, 300) maps to canvas (0, 0) when wrapper is 800x600 at (0,0)
    const marquee = new MarqueeSession(state.host, { x: 480, y: 320 }, true);
    marquee.move({ x: 900, y: 700 }); // clamped to (800, 600) -> canvas (400, 300)
    expect(state.getMarquee()).toEqual({ left: 480, top: 320, width: 320, height: 280 });
    expect([...canvas.selection].map((x) => x.id).sort()).toEqual(["a", "b"]);

    marquee.cancel();
    expect(state.getMarquee()).toBeNull();
  });

  it("EdgeCutSession removes crossed edges on commit and preserves them on cancel", () => {
    const a = makeNode("a", -200, -30);
    const b = makeNode("b", 100, -30);
    const edge: CanvasEdge = {
      id: "e1",
      from: { node: a, side: "right", end: "none" },
      to: { node: b, side: "left", end: "arrow" },
      path: { display: { getTotalLength: () => 0 } as unknown as SVGPathElement, interaction: {} as SVGPathElement },
      bezier: { from: { x: -80, y: 0 }, to: { x: 100, y: 0 }, cp1: { x: -20, y: 0 }, cp2: { x: 40, y: 0 }, path: "" },
    } as unknown as CanvasEdge;
    const canvas = makeCanvas([a, b], [edge]);
    const state = makeHost(canvas);

    // Sweep vertically across y=0 at x=0 (client x=400, y=250 -> 350)
    const aborted = new EdgeCutSession(state.host, { x: 400, y: 250 });
    aborted.move({ x: 400, y: 350 });
    expect([...state.getCut().ids]).toEqual(["e1"]);
    aborted.cancel();
    expect(canvas.edges.has("e1")).toBe(true);
    expect(state.getCut().trail).toEqual([]);

    const committed = new EdgeCutSession(state.host, { x: 400, y: 250 });
    committed.move({ x: 400, y: 350 });
    committed.end(true);
    expect(canvas.edges.has("e1")).toBe(false);
    expect(canvas.requestSave).toHaveBeenCalledTimes(1);
  });

  it("createGestureSession drags full downstream subtree on Ctrl/Cmd+drag and falls back to PanSession on locked cards", () => {
    const root = makeNode("root", 0, 0);
    const child = makeNode("child", 220, 0);
    const locked = makeNode("locked", -200, 0, 120, 60, true);
    const edge = {
      id: "e-rc",
      from: { node: root, side: "right", end: "none" },
      to: { node: child, side: "left", end: "arrow" },
    } as unknown as CanvasEdge;
    const canvas = makeCanvas([root, child, locked], [edge]);
    const state = makeHost(canvas);

    const subtreeSession = createGestureSession({
      host: state.host, pointerType: "mouse", button: 0, spacePan: false, xCut: false,
      ctrlOrMeta: true, shiftKey: false, shiftOrMod: true, longPressed: false, doubleClickEmpty: false,
      startClient: { x: 400, y: 300 }, downTime: 0, wasSelected: false, target: { kind: "node", node: root },
    });
    subtreeSession.move({ x: 450, y: 320 }, { shiftKey: false, disableSnap: true });
    expect(root.x).toBe(50);
    expect(child.x).toBe(270);
    subtreeSession.end(true);

    const lockedSession = createGestureSession({
      host: state.host, pointerType: "touch", button: 0, spacePan: false, xCut: false,
      ctrlOrMeta: false, shiftKey: false, shiftOrMod: false, longPressed: false, doubleClickEmpty: false,
      startClient: { x: 400, y: 300 }, downTime: 0, wasSelected: false, target: { kind: "node", node: locked },
    });
    expect(lockedSession).toBeInstanceOf(PanSession);
    lockedSession.cancel();
  });
});

describe("Wave 3: NodeCreator double-rAF editSoon contract", () => {
  it("defers startEditing across two animation frames and aborts if deselected in flight", () => {
    const rafQueue: Array<() => void> = [];
    const root = {
      win: {
        requestAnimationFrame: (cb: () => void) => {
          rafQueue.push(cb);
          return rafQueue.length;
        },
      },
      createEl: () => ({ hide: vi.fn(), addEventListener: vi.fn(), remove: vi.fn() }),
    } as unknown as HTMLElement;

    const n1 = makeNode("n1", 0, 0);
    const n2 = makeNode("n2", 100, 0);
    const canvas = makeCanvas([n1, n2]);
    const creator = new NodeCreator({} as App, canvas, { canvas, file: null } as unknown as CanvasView, root);

    creator.editSoon(n1);
    expect(n1.startEditing).not.toHaveBeenCalled();

    // Tick 1 queues tick 2
    rafQueue.shift()!();
    expect(n1.startEditing).not.toHaveBeenCalled();

    // Tick 2 starts editing because n1 is still selected
    rafQueue.shift()!();
    expect(n1.startEditing).toHaveBeenCalledTimes(1);

    // If selection changes before tick 2 fires, startEditing is safely skipped
    creator.editSoon(n2);
    rafQueue.shift()!();
    canvas.selectOnly(n1);
    rafQueue.shift()!();
    expect(n2.startEditing).not.toHaveBeenCalled();
    creator.destroy();
  });
});
