import { applyShiftAxisLock, findCutEdgeIds, shouldRollbackMicroDrag } from "@spatial-atlas/engine";
import {
  canvasDirectedEdges, dragSet, edgePoints, isLocked, marqueeHits, selectedNodes, setSelection, setView, toCanvas,
} from "../canvas-api";
import { Canvas, CanvasEdge, CanvasNode, isGroup } from "../canvas-types";
import { createStickyBoxSnapState, stepStickyBoxSnap, type StickyBoxSnapState } from "../core/box-snap";
import { BBox, Guide, Point, bboxFromPoints, distance, snapToGrid, unionBBox } from "../core/geometry";
import { resolveDragAction, type ToolMode } from "../core/gesture-policy";
import { collectDirectedSubtreeIds } from "../core/mindmap-flow";

export type GestureTarget =
  | { kind: "node"; node: CanvasNode }
  | { kind: "edge"; edge: CanvasEdge }
  | { kind: "background" };

export interface MoveModifiers {
  shiftKey: boolean;
  disableSnap: boolean;
}

export type SessionEndOutcome = "done" | "rollback-to-tap";

export interface GestureSession {
  move(clientPt: Point, mods: MoveModifiers): void;
  end(commit: boolean): SessionEndOutcome;
  cancel(): void;
}

export interface GestureSessionHost {
  readonly canvas: Canvas;
  tool(): ToolMode;
  layoutLocked(): boolean;
  handlesMouse(): boolean;
  isTrackpadActive(): boolean;
  setPanning(on: boolean): void;
  showGuides(guides: Guide[], snappedPulse?: boolean): void;
  showMarquee(box: { left: number; top: number; width: number; height: number } | null): void;
  showCutTrail?(trail: Point[], cutEdgeIds: ReadonlySet<string>): void;
  onDismissFocus(): void;
}

/** Single-finger or middle/right/Space camera pan session. */
export class PanSession implements GestureSession {
  private readonly startView: Point;

  constructor(private readonly host: GestureSessionHost, private readonly startClient: Point) {
    this.host.onDismissFocus();
    this.startView = { x: host.canvas.x, y: host.canvas.y };
    this.host.setPanning(true);
  }

  move(clientPt: Point): void {
    const c = this.host.canvas;
    setView(
      c,
      this.startView.x - (clientPt.x - this.startClient.x) / c.scale,
      this.startView.y - (clientPt.y - this.startClient.y) / c.scale,
      c.scale,
    );
  }

  end(_commit: boolean): SessionEndOutcome {
    this.host.setPanning(false);
    return "done";
  }

  cancel(): void {
    this.host.setPanning(false);
  }
}

/** Node (or Ctrl/Cmd subtree) drag session with Shift axis lock, sticky guides, grid snap, and micro-drag rollback. */
export class NodeDragSession implements GestureSession {
  private readonly origins: Map<CanvasNode, Point>;
  private readonly startBox: BBox;
  private readonly startCanvasPos: Point;
  private stickySnap: StickyBoxSnapState = createStickyBoxSnapState();
  private lastClient: Point;

  constructor(
    private readonly host: GestureSessionHost,
    private readonly nodes: readonly CanvasNode[],
    private readonly startClient: Point,
    private readonly downTime: number,
    private readonly wasSelected: boolean,
    private readonly now: () => number = () => performance.now(),
  ) {
    const c = host.canvas;
    this.origins = new Map(nodes.map((n) => [n, { x: n.x, y: n.y }]));
    this.startBox = unionBBox(nodes.map((n) => n.getBBox()))!;
    this.startCanvasPos = toCanvas(c, startClient);
    this.lastClient = startClient;
    for (const n of nodes) {
      n.nodeEl.addClass("is-dragging");
      n.updateZIndex();
    }
  }

  move(clientPt: Point, mods: MoveModifiers): void {
    this.lastClient = clientPt;
    const c = this.host.canvas;
    const cur = toCanvas(c, clientPt);
    const axis = applyShiftAxisLock(cur.x - this.startCanvasPos.x, cur.y - this.startCanvasPos.y, mods.shiftKey);
    let dx = axis.dx;
    let dy = axis.dy;
    let guides: Guide[] = [];
    let justSnapped = false;

    if (c.options.snapToObjects && !mods.disableSnap) {
      const moving = new Set(this.nodes);
      const others = c.getViewportNodes().filter((n) => !moving.has(n)).map((n) => n.getBBox());
      const snap = stepStickyBoxSnap({
        state: this.stickySnap,
        startBox: this.startBox,
        rawDx: dx,
        rawDy: dy,
        others,
        enterTol: 8 / c.scale,
        breakawayTol: 13 / c.scale,
      });
      dx = snap.dx;
      dy = snap.dy;
      guides = snap.guides;
      justSnapped = snap.justSnapped;
    }
    if (c.options.snapToGrid && !mods.disableSnap && guides.length === 0) {
      dx = snapToGrid(this.startBox.minX + dx, 20) - this.startBox.minX;
      dy = snapToGrid(this.startBox.minY + dy, 20) - this.startBox.minY;
    }
    for (const n of this.nodes) {
      const o = this.origins.get(n)!;
      n.moveTo({ x: o.x + dx, y: o.y + dy });
    }
    this.host.showGuides(guides, justSnapped);
  }

  end(commit: boolean): SessionEndOutcome {
    this.cleanupDom();
    const rollback = commit && shouldRollbackMicroDrag({
      isTrackpad: this.host.isTrackpadActive(),
      elapsedMs: this.now() - this.downTime,
      totalScreenDistPx: distance(this.lastClient, this.startClient),
      wasAlreadySelected: this.wasSelected,
    });
    if (rollback) {
      for (const [n, o] of this.origins) n.moveTo(o);
      return "rollback-to-tap";
    }
    this.host.canvas.requestSave();
    return "done";
  }

  cancel(): void {
    this.cleanupDom();
  }

  private cleanupDom(): void {
    for (const n of this.nodes) n.nodeEl.removeClass("is-dragging");
    this.host.showGuides([]);
  }
}

/** Marquee rubber-band box-selection session. */
export class MarqueeSession implements GestureSession {
  private readonly base: Set<CanvasNode>;

  constructor(private readonly host: GestureSessionHost, private readonly startClient: Point, additive: boolean) {
    this.host.onDismissFocus();
    this.base = additive ? new Set(selectedNodes(host.canvas)) : new Set();
  }

  move(clientPt: Point): void {
    const c = this.host.canvas;
    const rect = c.wrapperEl.getBoundingClientRect();
    const clamped = {
      x: Math.max(rect.left, Math.min(rect.right, clientPt.x)),
      y: Math.max(rect.top, Math.min(rect.bottom, clientPt.y)),
    };
    this.host.showMarquee({
      left: Math.min(this.startClient.x, clamped.x),
      top: Math.min(this.startClient.y, clamped.y),
      width: Math.abs(clamped.x - this.startClient.x),
      height: Math.abs(clamped.y - this.startClient.y),
    });
    const box = bboxFromPoints(toCanvas(c, this.startClient), toCanvas(c, clamped));
    setSelection(c, new Set([...this.base, ...marqueeHits(c, box)]));
  }

  end(_commit: boolean): SessionEndOutcome {
    this.host.showMarquee(null);
    return "done";
  }

  cancel(): void {
    this.host.showMarquee(null);
  }
}

/** Hold-`X` laser edge-cutting session. */
export class EdgeCutSession implements GestureSession {
  private readonly trail: Point[];
  private cutEdgeIds = new Set<string>();

  constructor(private readonly host: GestureSessionHost, startClient: Point) {
    this.host.onDismissFocus();
    this.trail = [toCanvas(host.canvas, startClient)];
  }

  move(clientPt: Point): void {
    const c = this.host.canvas;
    const cp = toCanvas(c, clientPt);
    const last = this.trail[this.trail.length - 1];
    if (!last || distance(cp, last) >= 4 / Math.max(0.2, c.scale)) {
      this.trail.push(cp);
      const edgePaths = [...c.edges.values()].map((e) => ({ id: e.id, points: edgePoints(e, 14) }));
      this.cutEdgeIds = new Set(findCutEdgeIds(this.trail, edgePaths));
      this.host.showCutTrail?.(this.trail, this.cutEdgeIds);
    }
  }

  end(commit: boolean): SessionEndOutcome {
    this.host.showCutTrail?.([], new Set());
    if (commit && this.cutEdgeIds.size > 0) {
      const c = this.host.canvas;
      for (const eid of this.cutEdgeIds) {
        const edge = c.edges.get(eid);
        if (edge) c.removeEdge(edge);
      }
      c.requestSave();
    }
    return "done";
  }

  cancel(): void {
    this.host.showCutTrail?.([], new Set());
  }
}

export interface CreateSessionParams {
  host: GestureSessionHost;
  pointerType: string;
  button: number;
  spacePan: boolean;
  xCut: boolean;
  ctrlOrMeta: boolean;
  shiftKey: boolean;
  shiftOrMod: boolean;
  longPressed: boolean;
  doubleClickEmpty: boolean;
  startClient: Point;
  downTime: number;
  wasSelected: boolean;
  target: GestureTarget;
}

/** Resolves drag policy and instantiates the concrete `GestureSession` once pointer slop is exceeded. */
export function createGestureSession(p: CreateSessionParams): GestureSession {
  const c = p.host.canvas;
  if (p.xCut) return new EdgeCutSession(p.host, p.startClient);

  const decision = resolveDragAction({
    pointerType: p.pointerType,
    button: p.button,
    tool: p.host.tool(),
    layoutLocked: p.host.layoutLocked(),
    mouseGestures: p.host.handlesMouse(),
    spacePan: p.spacePan,
    longPressed: p.longPressed,
    doubleClickEmpty: p.doubleClickEmpty,
    targetKind: p.target.kind,
    targetLocked: p.target.kind === "node" && isLocked(p.target.node),
    readonly: c.readonly,
    shiftKey: p.shiftKey,
    shiftOrMod: p.shiftOrMod,
  });

  if (decision.action === "drag" && p.target.kind === "node") {
    if (!c.selection.has(p.target.node)) {
      if (decision.additiveSelect) c.select(p.target.node);
      else c.selectOnly(p.target.node);
    }
    let baseNodes = selectedNodes(c);
    if (p.ctrlOrMeta && !p.shiftKey) {
      const subIds = collectDirectedSubtreeIds(baseNodes.map((n) => n.id), canvasDirectedEdges(c), { includeRoots: true });
      baseNodes = [...subIds].map((id) => c.nodes.get(id)).filter((n): n is CanvasNode => !!n && !isGroup(n));
    }
    const nodes = dragSet(c, baseNodes);
    if (nodes.length > 0) {
      return new NodeDragSession(p.host, nodes, p.startClient, p.downTime, p.wasSelected);
    }
  }

  if (decision.action === "marquee") {
    return new MarqueeSession(p.host, p.startClient, decision.additive);
  }

  return new PanSession(p.host, p.startClient);
}
