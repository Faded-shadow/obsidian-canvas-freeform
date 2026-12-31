import type { App, ItemView, TFile } from "obsidian";
import type { AllCanvasNodeData, CanvasData, CanvasEdgeData } from "obsidian/canvas";
import type { BBox, Point, Side } from "./core/geometry";

/** Minimal typings for Obsidian's internal (unpublished) canvas objects, verified against 1.14. */
export interface CanvasNode {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  zIndex: number;
  nodeEl: HTMLElement;
  canvas: Canvas;
  unknownData: Record<string, unknown>;
  isEditing: boolean;
  file?: TFile;
  text?: string;
  url?: string;
  label?: string;
  getBBox(): BBox;
  moveTo(p: Point): void;
  resize(size: { width: number; height: number }): void;
  moveAndResize(r: { x: number; y: number; width: number; height: number }): void;
  setColor(c: string): void;
  getData(): AllCanvasNodeData;
  startEditing(): void;
  blur(): void;
  updateZIndex(): void;
  renderZIndex(): void;
  render(): void;
}

interface EdgeEndpoint {
  node: CanvasNode;
  side: Side;
  end: "none" | "arrow";
}

export interface CanvasEdge {
  id: string;
  from: EdgeEndpoint;
  to: EdgeEndpoint;
  color: string;
  label?: string;
  canvas: Canvas;
  unknownData: Record<string, unknown>;
  path: { display: SVGPathElement; interaction: SVGPathElement };
  lineGroupEl: SVGGElement;
  lineEndGroupEl: SVGGElement;
  fromLineEnd?: { el: SVGElement; type: string } | null;
  toLineEnd?: { el: SVGElement; type: string } | null;
  bezier: { from: Point; to: Point; cp1: Point; cp2: Point; path: string };
  render(): void;
  updatePath(): void;
  getData(): CanvasEdgeData;
  setColor(c: string): void;
  setLabel?(s: string): void;
}

export type CanvasElement = CanvasNode | CanvasEdge;

export interface Canvas {
  app: App;
  view: ItemView & { file: TFile | null };
  nodes: Map<string, CanvasNode>;
  edges: Map<string, CanvasEdge>;
  selection: Set<CanvasElement>;
  x: number;
  y: number;
  zoom: number;
  scale: number;
  tx: number;
  ty: number;
  tZoom: number;
  zoomCenter: Point | null;
  readonly: boolean;
  wrapperEl: HTMLElement;
  options: { snapToObjects: boolean; snapToGrid: boolean };
  history: { canUndo(): boolean; canRedo(): boolean };
  select(el: CanvasElement): void;
  selectOnly(el: CanvasElement): void;
  deselectAll(): void;
  toggleSelect(el: CanvasElement): void;
  updateSelection(fn: () => void): void;
  createTextNode(o: { pos: Point; size?: { width: number; height: number }; text?: string; focus?: boolean; save?: boolean }): CanvasNode;
  createFileNode(o: { pos: Point; size?: { width: number; height: number }; file: TFile; subpath?: string; focus?: boolean; save?: boolean }): CanvasNode;
  createLinkNode(o: { pos: Point; size?: { width: number; height: number }; url: string; focus?: boolean; save?: boolean }): CanvasNode;
  createGroupNode(o: { pos: Point; size: { width: number; height: number }; label?: string; focus?: boolean; save?: boolean }): CanvasNode;
  importData(d: Partial<CanvasData>, clear?: boolean): void;
  getData(): CanvasData;
  getSelectionData(): CanvasData;
  removeNode(n: CanvasNode): void;
  removeEdge(e: CanvasEdge): void;
  deleteSelection(): void;
  requestSave(pushHistory?: boolean): void;
  undo(): void;
  redo(): void;
  zoomToSelection(): void;
  zoomToFit(): void;
  setViewport(x: number, y: number, zoom: number): void;
  markViewportChanged(): void;
  posFromClient(p: Point): Point;
  getViewportNodes(): CanvasNode[];
  getContainingNodes(b: BBox): CanvasNode[];
  toggleGridSnapping(): void;
  toggleObjectSnapping(): void;
}

export type CanvasView = ItemView & { canvas: Canvas; file: TFile | null };

export const isEdge = (el: CanvasElement): el is CanvasEdge => "from" in el && "to" in el && "path" in el;
export const isGroup = (n: CanvasNode): boolean => n.nodeEl.hasClass("canvas-node-group");
export const nodeType = (n: CanvasNode): string => (n.getData() as { type: string }).type;
