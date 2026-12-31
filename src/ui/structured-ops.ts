import { App, Notice, TFile } from "obsidian";
import { canvasDirectedEdges, createEdge, isLocked, openSpotFrom, selectedNodes, setSelection, uniqueNewFilePath } from "../canvas-api";
import { Canvas, CanvasEdge, CanvasNode, isGroup, nodeType } from "../canvas-types";
import { promoteTextNodeInDocument } from "../core/canvas-model";
import { createLifecycleScope } from "../core/lifecycle-scope";
import type { CanvasData } from "obsidian/canvas";
import { Point } from "../core/geometry";
import {
  collectDirectedSubtreeIds,
  extractNoteTitleAndBody,
  layoutOutlineForest,
  OutlineItem,
  serializeOutlineMarkdown,
} from "../core/mindmap-flow";
import { arrangeCanvasRectsTree } from "../core/structured-layout";
import { t } from "../i18n";
import { TextPromptModal } from "./modals";
import type { NodeHandles } from "./node-handles";

/** Contextual Tab growth: creates a connected child card to the right of the single selected node. */
export function growChildFromSelection(canvas: Canvas, handles: NodeHandles): CanvasNode | null {
  if (canvas.readonly) return null;
  const nodes = selectedNodes(canvas).filter((n) => !isGroup(n));
  if (nodes.length !== 1) return null;
  return handles.createConnected(nodes[0], "right");
}

/**
 * Contextual Shift+Enter growth: if the selected node has an incoming parent edge, branches a sibling
 * from that parent positioned below the selected node; otherwise spawns a connected card below.
 */
export function growSiblingFromSelection(canvas: Canvas, handles: NodeHandles): CanvasNode | null {
  if (canvas.readonly) return null;
  const nodes = selectedNodes(canvas).filter((n) => !isGroup(n));
  if (nodes.length !== 1) return null;
  const cur = nodes[0];
  let parent: CanvasNode | null = null;
  for (const edge of canvas.edges.values()) {
    if (edge.to.node === cur && edge.from.node !== cur && !isGroup(edge.from.node)) {
      parent = edge.from.node;
      break;
    }
  }
  if (!parent) return handles.createConnected(cur, "bottom");

  const w = cur.width;
  const h = cur.height;
  const pos = openSpotFrom(canvas, { x: cur.x, y: cur.y + h + 40 }, { width: w, height: h }, { x: 0, y: h + 36 }, 16);
  return handles.createConnected(parent, "right", { x: pos.x + w / 2, y: pos.y + h / 2 });
}

/** Creates a new Markdown note in the vault and connects it as a file card to `fromNode` (Canvas-only edge, no Frontmatter writeback). */
export function promptCreateConnectedNote(
  app: App,
  canvas: Canvas,
  sourcePath: string,
  fromNode: CanvasNode,
  afterCreate: (node: CanvasNode) => void,
  scope = createLifecycleScope(),
): void {
  if (canvas.readonly) return;
  new TextPromptModal(app, t("createLinkedNote"), "", t("newLinkedNotePlaceholder"), (rawTitle) => {
    const title = rawTitle.trim().replace(/[\\/:*?"<>|]/g, "-");
    if (!scope.isAlive() || !title) return;
    void (async () => {
      try {
        const filePath = await uniqueNewFilePath(app, sourcePath, title, "md");
        if (!scope.isAlive()) return;
        const file: TFile = await app.vault.create(filePath, `# ${title}\n\n`);
        if (!scope.isAlive()) return;
        const size = { width: 380, height: 240 };
        const b = fromNode.getBBox();
        const pos = openSpotFrom(canvas, { x: b.maxX + 100, y: b.minY }, size, { x: 0, y: size.height + 36 }, 12);
        const node = canvas.createFileNode({ pos, size, file, focus: false });
        createEdge(canvas, fromNode, "right", node, "left");
        afterCreate(node);
      } catch (err) {
        if (scope.isAlive()) new Notice(`${t("createCanvasFailed")} (${String(err)})`);
      }
    })();
  }, scope).open();
}

/** Quick-edit a Canvas edge label. */
export function promptEditEdgeLabel(
  app: App,
  canvas: Canvas,
  edge: CanvasEdge,
  onSaved?: () => void,
  scope = createLifecycleScope(),
): TextPromptModal | null {
  if (canvas.readonly) return null;
  const modal = new TextPromptModal(app, t("label"), edge.label ?? "", "", (val) => {
    if (!scope.isAlive()) return;
    if (edge.setLabel) edge.setLabel(val);
    else edge.label = val;
    edge.render();
    canvas.requestSave();
    onSaved?.();
  }, scope);
  modal.open();
  return modal;
}

/** P0: Promotes a Canvas text card in-place into a `.md` note, preserving position, color, and ALL connected edges. */
export async function promoteTextCardToNote(
  app: App,
  canvas: Canvas,
  sourcePath: string,
  node: CanvasNode,
  scope = createLifecycleScope(),
): Promise<CanvasNode | null> {
  if (!scope.isAlive() || canvas.readonly || nodeType(node) !== "text") return null;
  const originalText = node.text;
  const current = () => scope.isAlive() && !canvas.readonly && canvas.nodes.get(node.id) === node && node.text === originalText;
  try {
    const { title, body } = extractNoteTitleAndBody(node.text ?? "", t("canvasNoteFallback"));
    const filePath = await uniqueNewFilePath(app, sourcePath, title, "md");

    if (!current()) return null;
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const content = [
      "---",
      "type: note",
      "aliases: []",
      `created: ${stamp}`,
      "tags: []",
      "---",
      `# ${title}`,
      "",
      `## ${t("noteSectionNotes")}`,
      body || "- ",
      "",
      `## ${t("noteSectionInsights")}`,
      "- ",
      "",
    ].join("\n");

    const file = await app.vault.create(filePath, content);
    if (!current()) return null;
    // Replace just the promoted card and its incident edges to retain unrelated live objects.
    const snapshot = {
      nodes: [{ ...node.unknownData, ...node.getData() }],
      edges: [...canvas.edges.values()]
        .filter(e => e.from.node === node || e.to.node === node)
        .map(e => ({ ...e.unknownData, ...e.getData() })),
    };
    const promoted = promoteTextNodeInDocument(snapshot, node.id, filePath);
    canvas.removeNode(node);
    try {
      canvas.importData(promoted as unknown as CanvasData);
      if (!canvas.nodes.has(node.id)) throw new Error("Missing promoted card");
    } catch (error) {
      canvas.importData(snapshot);
      throw error;
    }
    const fileNode = canvas.nodes.get(node.id)!;
    canvas.selectOnly(fileNode);
    canvas.requestSave();
    new Notice(t("promotedToNote").replace("{name}", file.basename));
    return fileNode;
  } catch (err) {
    if (!scope.isAlive()) return null;
    console.error("Canvas Freeform: failed to promote text card to note", err);
    new Notice(t("promoteFailed"));
    return null;
  }
}

/** P1: Arranges selected cards (or single root's full downstream subtree) as a clean left-to-right tree. */
export function arrangeSelectionOrSubtreeTree(canvas: Canvas): void {
  if (canvas.readonly) return;
  let picked = selectedNodes(canvas).filter((n) => !isGroup(n) && !isLocked(n));
  if (picked.length === 0) return;
  const directed = canvasDirectedEdges(canvas);
  if (picked.length === 1) {
    const ids = collectDirectedSubtreeIds([picked[0].id], directed, { includeRoots: true });
    picked = [...ids].map((id) => canvas.nodes.get(id)).filter((n): n is CanvasNode => !!n && !isGroup(n) && !isLocked(n));
  }
  if (picked.length < 2) return;
  const rects = picked.map((n) => ({
    id: n.id,
    x: n.x,
    y: n.y,
    width: n.width,
    height: n.height,
    label: n.file?.basename ?? n.text?.slice(0, 32) ?? n.id,
  }));
  const map = arrangeCanvasRectsTree(rects, directed, { rootId: picked[0].id });
  for (const n of picked) {
    const p = map.get(n.id);
    if (p) n.moveTo(p);
  }
  canvas.requestSave();
}

/** P2: Pastes an indented Markdown outline as a connected mind-map tree of text cards. */
export function pasteMarkdownOutlineToCanvas(canvas: Canvas, items: ReadonlyArray<OutlineItem>, origin: Point): CanvasNode[] {
  if (canvas.readonly || items.length === 0) return [];
  const placed = layoutOutlineForest(items, origin);
  const byTemp = new Map<string, CanvasNode>();
  for (const pn of placed.nodes) {
    const card = canvas.createTextNode({ pos: { x: pn.x, y: pn.y }, size: { width: pn.width, height: pn.height }, text: pn.text, focus: false });
    byTemp.set(pn.tempId, card);
  }
  for (const pe of placed.edges) {
    const from = byTemp.get(pe.fromTempId);
    const to = byTemp.get(pe.toTempId);
    if (from && to) createEdge(canvas, from, "right", to, "left");
  }
  const created = [...byTemp.values()];
  if (created.length > 0) {
    setSelection(canvas, created);
    canvas.requestSave();
    new Notice(t("pastedOutlineCards").replace("{count}", String(created.length)));
  }
  return created;
}

/** P2: Copies selected card(s) and their downstream subtree as an indented Markdown outline. */
export async function copySelectionSubtreeOutline(canvas: Canvas, scope = createLifecycleScope()): Promise<void> {
  const roots = selectedNodes(canvas).filter((n) => !isGroup(n));
  if (roots.length === 0) return;
  const directed = canvasDirectedEdges(canvas);
  const ids = collectDirectedSubtreeIds(roots.map((n) => n.id), directed, { includeRoots: true });
  const nodes: Array<{ id: string; label: string; y: number; isMarkdownNote: boolean }> = [];
  for (const id of ids) {
    const n = canvas.nodes.get(id);
    if (!n || isGroup(n)) continue;
    const isMd = nodeType(n) === "file" && n.file?.extension === "md";
    const label = isMd
      ? n.file!.basename
      : (n.text ?? "").trim().split(/\r?\n/)[0]?.replace(/^(?:#{1,6}|[-*+])\s+/, "").trim() || n.id;
    nodes.push({ id: n.id, label, y: n.y, isMarkdownNote: isMd });
  }
  const md = serializeOutlineMarkdown(nodes, directed);
  if (!md) return;
  try {
    await navigator.clipboard.writeText(md);
    if (scope.isAlive()) new Notice(t("copiedOutlineCards").replace("{count}", String(nodes.length)));
  } catch {
    if (scope.isAlive()) new Notice(t("clipboardWriteFailed"));
  }
}
