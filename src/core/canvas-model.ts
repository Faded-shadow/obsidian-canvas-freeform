interface RawCanvasNode {
  [key: string]: unknown;
  id?: string;
  type: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

interface RawCanvasEdge {
  [key: string]: unknown;
  id?: string;
  fromNode: string;
  toNode: string;
}

export interface RawCanvasPayload {
  [key: string]: unknown;
  nodes: RawCanvasNode[];
  edges?: RawCanvasEdge[];
}

export interface CanvasDocument {
  [key: string]: unknown;
  nodes: RawCanvasNode[];
  edges: RawCanvasEdge[];
}

export function assertCanvasPath(path: string): boolean {
  return typeof path === "string" && /\.canvas$/i.test(path);
}

export function createEmptyCanvasDocument(): CanvasDocument {
  return { nodes: [], edges: [] };
}

export function serializeCanvasDocument(doc: CanvasDocument): string {
  return JSON.stringify(doc, null, "\t");
}

interface MergedCanvasResult {
  doc: CanvasDocument;
  addedNodeIds: string[];
  addedEdgeIds: string[];
  addedNodes: RawCanvasNode[];
  addedEdges: RawCanvasEdge[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

function nonBlank(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function positive(value: unknown): value is number {
  return finite(value) && value > 0;
}

export function hasNodePayload(node: RawCanvasNode): boolean {
  if (!node || !nonBlank(node.type)) return false;
  switch (node.type) {
    case "text": return typeof node.text === "string";
    case "file": return nonBlank(node.file);
    case "link": return nonBlank(node.url);
    case "group": return node.label === undefined || typeof node.label === "string";
    default: return true;
  }
}

function parse(raw: string, requireArrays: boolean): CanvasDocument {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SyntaxError("Expected a canvas object");
  const doc = (requireArrays ? value : { nodes: [], edges: [], ...value }) as CanvasDocument;
  if (!Array.isArray(doc.nodes) || !Array.isArray(doc.edges)) throw new SyntaxError("Invalid canvas arrays");

  const nodeIds = new Set<string>();
  for (const node of doc.nodes) {
    if (!nonBlank(node?.id) || nodeIds.has(node.id) || !hasNodePayload(node) ||
        !finite(node.x) || !finite(node.y) || !positive(node.width) || !positive(node.height)) {
      throw new SyntaxError("Invalid canvas node");
    }
    nodeIds.add(node.id);
  }
  const edgeIds = new Set<string>();
  for (const edge of doc.edges) {
    if (!nonBlank(edge?.id) || nodeIds.has(edge.id) || edgeIds.has(edge.id) ||
        !nodeIds.has(edge.fromNode) || !nodeIds.has(edge.toNode)) throw new SyntaxError("Invalid canvas edge");
    edgeIds.add(edge.id);
  }
  return doc;
}

export function parseExistingCanvasDocument(raw: string): CanvasDocument {
  return parse(raw, false);
}

export function prepareCanvasPatch(raw: string) {
  return { data: parse(raw, true) };
}

export function promoteTextNodeInDocument(doc: CanvasDocument, nodeId: string, targetFilePath: string): CanvasDocument {
  const source = doc.nodes.find(node => node.id === nodeId);
  if (source?.type !== "text" || !targetFilePath.trim()) throw new Error("Invalid text node promotion");
  const { text, ...rest } = source;
  const promoted = { ...rest, type: "file", file: targetFilePath };
  // Stable IDs keep all connectors intact, including their native and extension fields.
  return { ...doc, nodes: doc.nodes.map(node => node === source ? promoted : node) };
}

const nativeFields = {
  nodes: new Set(["id", "type", "x", "y", "width", "height", "color", "text", "file", "subpath", "url", "label", "background", "backgroundStyle"]),
  edges: new Set(["id", "fromNode", "fromSide", "fromEnd", "toNode", "toSide", "toEnd", "color", "label"]),
};

type Fields = Record<string, unknown>;

function extensionFields(kind: keyof typeof nativeFields, data: Fields = {}): Fields {
  return Object.fromEntries(Object.entries(data).filter(([key]) => !nativeFields[kind].has(key)));
}

type LiveExtensions = { [K in keyof typeof nativeFields]: ReadonlyMap<string, { unknownData: Fields }> };

// Prepare before vault access so a malformed replacement never reaches the write transaction.
export function mergeCanvasPatch(existing: CanvasDocument, incomingRaw: string | ReturnType<typeof prepareCanvasPatch>,
  live?: LiveExtensions): CanvasDocument {
  const patch = (typeof incomingRaw === "string" ? prepareCanvasPatch(incomingRaw) : incomingRaw).data;
  // Native fields may be cleared. Only carry extensions across matching IDs.
  const result: Fields = { ...existing, ...patch };
  for (const kind of ["nodes", "edges"] as const) {
    const byId = new Map<string, Fields>();
    for (const item of (existing[kind] ?? []) as Fields[]) {
      if (typeof item.id === "string") byId.set(item.id, item);
    }
    result[kind] = (patch[kind] as Fields[]).map(item => {
      if (typeof item.id !== "string") return item;
      const previous = { ...byId.get(item.id), ...live?.[kind].get(item.id)?.unknownData };
      return { ...extensionFields(kind, previous), ...item };
    });
  }
  return result as CanvasDocument;
}

/** Place the incoming cluster to the right without moving existing cards. */
export function appendCanvasPayload(parsed: CanvasDocument, payload: RawCanvasPayload): MergedCanvasResult {
  const { nodes: existingNodes, edges: existingEdges } = parsed;

  const nodeIds = new Set<string>();
  const usedIds = new Set<string>();
  for (const edge of existingEdges) if (typeof edge.id === "string") usedIds.add(edge.id);
  let existingMaxRight = -Infinity;
  let existingMinTop = Infinity;

  for (const n of existingNodes) {
    if (n.id) {
      nodeIds.add(n.id);
      usedIds.add(n.id);
    }
    if (finite(n.x) && finite(n.y)) {
      const w = positive(n.width) ? n.width : 280;
      existingMaxRight = Math.max(existingMaxRight, n.x + w);
      existingMinTop = Math.min(existingMinTop, n.y);
    }
  }

  // Never redirect an edge from a discarded node to an existing card with the same ID.
  const discarded = new Set<string>();
  const incomingNodes = (payload.nodes ?? []).filter(node => {
    if (hasNodePayload(node)) return true;
    if (nonBlank(node?.id)) discarded.add(node.id);
    return false;
  });
  let inMinX = Infinity;
  let inMinY = Infinity;
  for (const n of incomingNodes) {
    if (finite(n.x)) inMinX = Math.min(inMinX, n.x);
    if (finite(n.y)) inMinY = Math.min(inMinY, n.y);
  }
  const hasExisting = finite(existingMinTop);
  const shiftX = hasExisting && Number.isFinite(inMinX) ? Math.round(existingMaxRight + 80 - inMinX) : 0;
  const shiftY = hasExisting && Number.isFinite(inMinY) ? Math.round(existingMinTop - inMinY) : 0;

  let sequence = 0;
  function allocate(preferred?: string): string {
    let id = typeof preferred === "string" ? preferred : "";
    while (!id.trim() || usedIds.has(id)) id = "import-" + ++sequence;
    usedIds.add(id);
    return id;
  }

  const idMap = new Map<string, string>();
  const addedNodes: RawCanvasNode[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  incomingNodes.forEach((raw, idx) => {
    const nextId = allocate(raw.id);
    nodeIds.add(nextId);
    if (nonBlank(raw.id)) idMap.set(raw.id, nextId);

    const w = positive(raw.width) ? raw.width : 280;
    const h = positive(raw.height) ? raw.height : 160;
    const shiftedX = (finite(raw.x) ? raw.x : idx * 320) + shiftX;
    const shiftedY = (finite(raw.y) ? raw.y : 0) + shiftY;
    // Even finite inputs can overflow when translated or combined with a dimension.
    const x = finite(shiftedX + w) ? shiftedX : idx * 320;
    const y = finite(shiftedY + h) ? shiftedY : 0;
    const node: RawCanvasNode = { ...raw, id: nextId, x, y, width: w, height: h };
    addedNodes.push(node);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  });

  const addedEdges: RawCanvasEdge[] = [];
  for (const rawEdge of payload.edges ?? []) {
    if (!rawEdge || discarded.has(rawEdge.fromNode) || discarded.has(rawEdge.toNode)) continue;
    const fromNode = idMap.get(rawEdge.fromNode) ?? rawEdge.fromNode;
    const toNode = idMap.get(rawEdge.toNode) ?? rawEdge.toNode;
    if (!nodeIds.has(fromNode) || !nodeIds.has(toNode) || fromNode === toNode) continue;
    const edgeId = allocate(rawEdge.id);
    addedEdges.push({ ...rawEdge, id: edgeId, fromNode, toNode });
  }

  return {
    addedNodeIds: addedNodes.map(n => n.id!),
    addedEdgeIds: addedEdges.map(e => e.id!),
    doc: {
      ...payload,
      ...parsed,
      nodes: [...existingNodes, ...addedNodes],
      edges: [...existingEdges, ...addedEdges],
    },
    addedNodes,
    addedEdges,
    bounds: addedNodes.length ? { minX, minY, maxX, maxY } : null,
  };
}
