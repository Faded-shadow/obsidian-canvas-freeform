import type { DirectedEdgeRef, Point } from "./geometry";

export interface OutlineItem { text: string; children: OutlineItem[] }
interface OutlinePlacedNode extends Point {
  tempId: string;
  text: string;
  width: number;
  height: number;
  depth: number;
  parentTempId: string | null;
}
interface OutlinePlacementResult {
  nodes: OutlinePlacedNode[];
  edges: Array<{ fromTempId: string; toTempId: string }>;
}

function adjacency(edges: readonly DirectedEdgeRef[]) {
  const next = new Map<string, string[]>();
  for (const { from, to } of edges) {
    const list = next.get(from);
    if (list) list.push(to);
    else next.set(from, [to]);
  }
  return next;
}

export function collectDirectedSubtreeIds(rootIds: Iterable<string>, edges: readonly DirectedEdgeRef[],
  options?: { includeRoots?: boolean; excludeIds?: ReadonlySet<string> }): Set<string> {
  const seen = new Set(rootIds), queue = [...seen], next = adjacency(edges);
  const result = new Set(options?.includeRoots ? queue.filter(id => !options.excludeIds?.has(id)) : []);
  for (let i = 0; i < queue.length; i++) {
    for (const id of next.get(queue[i]) ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(id); // Excluded nodes can still lead to visible descendants.
      if (!options?.excludeIds?.has(id)) result.add(id);
    }
  }
  return result;
}

export function parseMarkdownOutline(markdown: string): OutlineItem[] {
  const lines = markdown.replace(/\r\n/g, "\n").replace(/^---[ \t]*\n(?:[^\n]*\n)*?---[ \t]*(?:\n|$)/, "").split("\n");
  const roots: OutlineItem[] = [], stack: { indent: number; item: OutlineItem }[] = [];
  for (const line of lines) {
    const match = /^([ \t]*)(?:[-*+]|\d+[.)])[ \t]+(.*)$/.exec(line);
    if (!match) continue;
    const indent = match[1].replace(/\t/g, "  ").length;
    const item: OutlineItem = { text: match[2].trim().replace(/^\[[ xX]\](?:\s+|$)/, ""), children: [] };
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    (stack[stack.length - 1]?.item.children ?? roots).push(item);
    stack.push({ indent, item });
  }
  return roots;
}

export function layoutOutlineForest(items: readonly OutlineItem[], origin: Point,
  { width = 240, height = 84, gapX = 90, gapY = 28 } = {}): OutlinePlacementResult {
  const nodes: OutlinePlacedNode[] = [], edges: OutlinePlacementResult["edges"] = [];
  let leaf = 0;
  function place(item: OutlineItem, depth: number, parentTempId: string | null): number {
    const tempId = `o-${nodes.length + 1}`;
    const node = { tempId, text: item.text, x: Math.round(origin.x + depth * (width + gapX)), y: 0,
      width, height, depth, parentTempId };
    nodes.push(node);
    if (parentTempId !== null) edges.push({ fromTempId: parentTempId, toTempId: tempId });
    const ys = item.children.map(child => place(child, depth + 1, tempId));
    return node.y = ys.length ? (ys[0] + ys[ys.length - 1]) / 2 : leaf++ * (height + gapY);
  }
  for (const root of items) place(root, 0, null);
  const offset = origin.y - height / 2 - (nodes[0]?.y ?? 0);
  for (const node of nodes) node.y += offset;
  return { nodes, edges };
}

export function serializeOutlineMarkdown(nodes: ReadonlyArray<{ id: string; label: string; y?: number; isMarkdownNote?: boolean }>,
  edges: readonly DirectedEdgeRef[], options?: { wikilinkNotes?: boolean; indent?: string }): string {
  const sorted = [...nodes].sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  const rank = new Map(sorted.map((n, i) => [n.id, i]));
  const internal = edges.filter(e => rank.has(e.from) && rank.has(e.to));
  const next = adjacency(internal), children = new Set(internal.map(e => e.to));
  for (const list of next.values()) list.sort((a, b) => rank.get(a)! - rank.get(b)!);
  const seen = new Set<string>(), lines: string[] = [];
  function visit(id: string, depth: number) {
    if (seen.has(id)) return;
    seen.add(id);
    const n = sorted[rank.get(id)!];
    const label = n.isMarkdownNote && options?.wikilinkNotes !== false ? `[[${n.label}]]` : n.label;
    lines.push(`${(options?.indent ?? "  ").repeat(depth)}- ${label}`);
    for (const child of next.get(id) ?? []) visit(child, depth + 1);
  }
  for (const n of sorted) if (!children.has(n.id)) visit(n.id, 0);
  for (const n of sorted) visit(n.id, 0); // Components without roots (cycles).
  return lines.join("\n");
}

export function extractNoteTitleAndBody(rawText: string, fallbackTitle = "Note"): { title: string; body: string } {
  const [first, ...lines] = rawText.split(/\r\n|[\r\n]/);
  const cleaned = first.trimStart().replace(/^(?:#{1,6}|[-*+]|\d+[.)])(?:\s+|$)/, "").trim().replace(/[\\/:*?"<>|]/g, "-");
  const title = Array.from(cleaned || fallbackTitle).slice(0, 60).join("");
  if (first.trim() && first !== title) return { title, body: [first, ...lines].join("\n") };
  const start = lines.findIndex(line => line.trim().length > 0);
  const body = start < 0 ? "" : lines.slice(start).join("\n").trimEnd();
  return { title, body };
}
