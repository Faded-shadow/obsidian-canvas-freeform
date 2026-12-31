import {
  appendCanvasPayload, assertCanvasPath, createEmptyCanvasDocument, mergeCanvasPatch,
  parseExistingCanvasDocument, promoteTextNodeInDocument, serializeCanvasDocument,
} from "../src/core/canvas-model";
import { DEFAULT_SETTINGS, normalizePluginState, renameScenePath, deleteScenePath } from "../src/core/state-model";
import { createLifecycleScope } from "../src/core/lifecycle-scope";
import assert from "node:assert/strict";
import { it, vi } from "vitest";
import { ChaosHost, LiveEdge, frontmatter } from "./support/chaos-host";
import Plugin from "../src/main";
import { applyCanvasPinch, beginCanvasPinch, createEdge } from "../src/canvas-api";
import { extractNoteTitleAndBody, parseMarkdownOutline } from "../src/core/mindmap-flow";
import { arrangeCanvasRectsColumn } from "../src/core/structured-layout";
import { addScene, updateScene, removeScene } from "../src/core/scenes";
import { applyZoomDetent, createZoomDetentState } from "../src/spatial-engine/camera-detent";
import { eraseAt, lassoSelect, parseDrawingSvg, strokesToSvg, translateStrokes, type Stroke } from "../src/core/drawing";
import { promoteTextCardToNote, copySelectionSubtreeOutline, pasteMarkdownOutlineToCanvas } from "../src/ui/structured-ops";
import { exportCanvas } from "../src/ui/export";
import { saveNoteSummary } from "../src/ui/summary-edit-modal";

vi.mock("obsidian", async () => (await import("./support/chaos-host")).obsidian);

function mulberry32(seed: number) {
  return () => {
    let t = seed += 0x6d2b79f5;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function count(key: string, fallback: number) {
  const n = Number(process.env[key] ?? fallback);
  assert(Number.isSafeInteger(n) && n > 0, key);
  return n;
}

const steps = count("CHAOS_STEPS", 100);
const seeds = count("CHAOS_SEEDS", 20);
const compact = (s: string) => s.replace(/\s/g, "");
const pos = { x: 10, y: 20 };
const size = { width: 240, height: 150 };
const card = { ...pos, ...size, id: "a", type: "text", text: "Root" };
const edge = { id: "e", fromNode: "a", toNode: "b", fromSide: "right", toSide: "left" };
const sample = { nodes: [card, { ...card, id: "b", x: 400 }], edges: [edge] };
const patch = JSON.stringify(sample);

const invalidPayloads = [
  { type: "text", text: undefined }, { type: "text", text: 42 }, { type: "file", file: "  " },
  { type: "link", url: null }, { type: "group", label: false }, { type: "\t" }, { type: 7 },
];

it("rejects corrupt graph records and skips malformed incoming payloads", () => {
  const random = mulberry32(311);
  for (let i = 0; i < 500; i++) {
    const fields = invalidPayloads[Math.floor(random() * invalidPayloads.length)];
    const bad = { ...card, ...fields, id: "invalid" };
    const brokenEdge = { ...edge, id: "extra", toNode: bad.id };
    const mixed = { nodes: [...sample.nodes, bad], edges: [...sample.edges, brokenEdge] };
    for (const doc of [mixed, { ...mixed, nodes: sample.nodes }]) {
      const raw = JSON.stringify(doc);
      assert.throws(() => parseExistingCanvasDocument(raw), SyntaxError);
      assert.throws(() => mergeCanvasPatch(sample, raw), SyntaxError);
    }
    // Cross-plugin calls can supply non-string types despite the TypeScript contract.
    const result = appendCanvasPayload(createEmptyCanvasDocument(), mixed as typeof sample);
    assert.deepEqual(result.doc, sample);
  }
});

it("keeps anonymous cards out of the source ID map across repeated imports", () => {
  const random = mulberry32(412);
  let doc = createEmptyCanvasDocument();
  for (let i = 0; i < 300; i++) {
    const index = 1 + Math.floor(random() * 6);
    const explicit = "in-" + index;
    const anonymous = Array.from({ length: index }, () => ({ type: "text", text: "anonymous" }));
    const result = appendCanvasPayload(doc, {
      nodes: [{ ...card, id: explicit }, ...anonymous, { ...card, id: "target" }],
      edges: [{ fromNode: explicit, toNode: "target" }, { fromNode: "target", toNode: explicit }],
    });
    const source = result.addedNodeIds[0];
    const target = result.addedNodeIds[index + 1];
    assert.deepEqual(result.addedEdges.map(e => [e.fromNode, e.toNode]), [[source, target], [target, source]]);
    doc = result.doc;
  }
});

it("preserves graph identity and extensions through randomized model transitions", () => {
  const random = mulberry32(927);
  assert(assertCanvasPath("A.CANVAS") && !assertCanvasPath("A.canvas.md"));
  for (const raw of ["", "  ", "null", "{", "[]", "42", "false"]) {
    assert.throws(() => parseExistingCanvasDocument(raw), SyntaxError);
  }
  let doc = createEmptyCanvasDocument();
  for (let i = 0; i < 500; i++) {
    if (i % 20 === 0) doc = { ...createEmptyCanvasDocument(), vendor: { i } };
    const before = serializeCanvasDocument(doc);
    const extra = { vendor: [random(), false, null] };
    const invalid = () => [NaN, Infinity, -Infinity, -1, 0][Math.floor(random() * 5)];
    const payload = {
      nodes: sample.nodes.map(n => ({ ...n, ...extra, x: invalid(), y: invalid(), width: invalid(), height: invalid() })),
      edges: [{ ...edge, ...extra, id: random() < 0.5 ? "a" : "e" }, { ...edge, fromNode: "missing" }],
    };
    const { doc: next, addedNodeIds, addedEdgeIds } = appendCanvasPayload(doc, payload);
    assert.equal(serializeCanvasDocument(doc), before);
    assert.equal(addedEdgeIds.length, 1);
    for (const n of next.nodes.slice(-2)) {
      assert([n.x, n.y, n.width, n.height].every(Number.isFinite));
      assert(n.width! > 0 && n.height! > 0);
    }
    const brokenNode = random() < 0.5 ? { id: card.id } : { ...card, width: invalid() };
    assert.throws(() => mergeCanvasPatch(next, JSON.stringify({ nodes: [brokenNode], edges: [] })), SyntaxError);
    assert.throws(() => mergeCanvasPatch(next, JSON.stringify({ nodes: [card], edges: [edge] })), SyntaxError);
    const indent = (random() < 0.5 ? " " : "\t").repeat(1 + Math.floor(random() * 8));
    assert.equal(extractNoteTitleAndBody("Title\n \t\n" + indent + "code  \n").body, indent + "code");
    const ids = [...next.nodes, ...next.edges].map(item => item.id);
    assert.equal(new Set(ids).size, ids.length);
    const last = next.edges[next.edges.length - 1];
    assert.deepEqual([last.fromNode, last.toNode], addedNodeIds);
    assert.deepEqual(addedEdgeIds, [last.id]);
    const raw = JSON.stringify({
      nodes: next.nodes.map(({ vendor, ...n }) => n),
      edges: next.edges.map(({ vendor, ...e }) => e),
    });
    assert.deepEqual(mergeCanvasPatch(next, raw), next);
    assert.throws(() => mergeCanvasPatch(next, JSON.stringify({ nodes: [card], edges: [{ ...edge, id: "a" }] })));
    const index = random() < 0.5 ? 0 : 1;
    const id = addedNodeIds[index];
    doc = promoteTextNodeInDocument(next, id, "note.md");
    const { text, ...original } = next.nodes.find(n => n.id === id)!;
    assert.deepEqual(doc.nodes.find(n => n.id === id), { ...original, type: "file", file: "note.md" });
    assert.deepEqual(doc.edges, next.edges);
    assert.deepEqual(parseExistingCanvasDocument(serializeCanvasDocument(doc)), doc);
  }
});

it("normalizes corrupt state and isolates disposal across randomized lifetimes", () => {
  const random = mulberry32(444);
  for (const raw of [null, undefined, true, 12, [], "bad"]) {
    assert.deepEqual(normalizePluginState(raw).settings, DEFAULT_SETTINGS);
  }
  for (let i = 0; i < 500; i++) {
    const gain = random() * 6 - 2;
    const scene = { id: "s", name: "Scene", x: random(), y: i, zoom: 0 };
    const state = normalizePluginState({
      settings: { trackpadPanGain: gain, trackpadFeelPreset: "bad", wheelMode: "bad", showGrid: 0 },
      scenes: { a: [null, scene, { ...scene, width: -1 }], b: false },
    });
    assert.deepEqual(state.settings, { ...DEFAULT_SETTINGS, trackpadPanGain: Math.min(1.4, Math.max(0.45, gain)) });
    const moved = renameScenePath(state.scenes, "a", "b");
    assert.deepEqual(moved.b, [scene]);
    assert.deepEqual(Object.keys(deleteScenePath(moved, "b")), []);
    assert.deepEqual(state.scenes.a, [scene]);
    assert.deepEqual(normalizePluginState(state), state);
    const parent = createLifecycleScope();
    const scope = createLifecycleScope(parent);
    const token = scope.token();
    assert(scope.isCurrent(token));
    let calls = 0, expected = 0;
    for (let j = 0; j < 10; j++) {
      const off = scope.onDispose(() => { assert(!scope.isCurrent(token)); calls++; });
      if (random() < 0.5) off();
      else expected++;
    }
    if (random() < 0.5) scope.dispose();
    parent.dispose();
    scope.dispose();
    assert(!scope.isAlive() && !scope.isCurrent(token));
    scope.onDispose(() => calls++);
    assert.equal(calls, expected + 1);
  }
});

it.each(["sync", "microtask", "delayed", "during-next-read"] as const)("vault events %s", async mode => {
  const h = new ChaosHost();
  h.mode = mode;
  const log: string[] = [];
  for (const key of ["create", "modify", "rename", "delete"]) h.vault.on(key, () => log.push(key));
  for (const key of ["changed", "resolved"]) h.metadata.on(key, () => log.push(key));
  await h.vault.adapter.write("a.md", "0");
  const file = h.vault.getFileByPath("a.md")!;
  assert.equal(log.length, mode === "sync" || mode === "microtask" ? 3 : 0);
  const increment = (v: string) => String(Number(v) + 1);
  await Promise.all([h.vault.process(file, increment), h.vault.process(file, increment)]);
  await h.vault.rename(file, "b.md");
  assert.equal(await h.vault.adapter.read("b.md"), "2");
  assert.equal((await h.vault.adapter.stat("b.md"))?.mtime, file.stat.mtime);
  await h.vault.delete(file);
  h.flush();
  await assert.rejects(h.vault.adapter.read("missing"), /Missing/);
  assert.deepEqual(log, [...["create", "modify", "modify", "rename"].flatMap(k => [k, "changed", "resolved"]), "delete", "resolved"]);
});

it.each(Array.from({ length: seeds }, (_, i) => i + 1))("chaos seed %i", async seed => {
  const random = mulberry32(seed);
  const int = (max: number) => Math.floor(random() * max);
  const pick = <T,>(items: readonly T[]) => items[int(items.length)];
  const host = new ChaosHost();
  for (const [key, value] of Object.entries(host.globals)) vi.stubGlobal(key, value);
  const { vault, app } = host;
  const initial = {
    vendor: { seed, values: [0, false, null] },
    nodes: [{ ...card, privateNode: seed, cpShape: "ellipse", cpSticky: true, cpLocked: true }, sample.nodes[1]],
    edges: [{ ...edge, privateEdge: seed, cpPath: "straight" }],
  };
  const main = host.seed("Board.canvas", JSON.stringify(initial));
  const bridge = host.seed("Bridge.canvas", JSON.stringify(initial));
  const board = host.open(main);
  const c = board.canvas;
  const protectedFiles = new Map<string, string | ArrayBuffer>();
  const bodies = new Map<string, string>();
  const broken = ["zero.canvas", "bad.canvas", "other.md", "trap.png", "payload.canvas", "edge.canvas"];
  const corrupt = JSON.stringify({ nodes: [{ ...card, ...pick(invalidPayloads) }], edges: [] });
  const dangling = JSON.stringify({ nodes: [card], edges: [edge] });
  for (const [i, p] of broken.entries()) host.seed(p, ["", "{broken", patch, "not svg", corrupt, dangling][i]);
  for (const p of ["Board.svg", "Board.png", "Board.pdf", "Title.md", "media.png"]) host.seed(p, "original");
  for (const [p, value] of host.files) if (p !== main.path && p !== bridge.path) protectedFiles.set(p, value);
  for (const p of ["plain.md", "meta.md"]) {
    const body = "\r\n # 🚀 café\n\n---\nline " + seed + "  \r\n";
    bodies.set(p, body);
    host.seed(p, (p === "plain.md" ? "" : "---\r\ntags: [\"tag\"]\r\nsummary: old\r\n---\r\n") + body);
  }
  const stroke = (): Stroke => ({
    tool: pick(["marker", "pen"] as const), width: 2 + int(10) * 2, color: "#112233",
    points: Array.from({ length: 2 + int(10) }, () => ({ x: int(100), y: int(100) })),
  });
  const svg = host.seed("ink.svg", strokesToSvg([stroke()])!.svg);
  const drawing = board.createFileNode({ pos, size, file: svg });
  const trap = board.createFileNode({ pos, size, file: host.registry.get("trap.png")! });
  drawing.unknownData.cpDrawing = trap.unknownData.cpDrawing = true;
  board.requestSave();
  const native = LiveEdge.prototype.updatePath;
  let calls = 0;
  const wrap = () => host.wrapEdges(() => calls++);
  let wrapper = wrap();
  let plugin = new Plugin(app, {} as never);
  const ctl = () => plugin.activeController()!;
  let step = 0;
  let action = "load";
  let detent = createZoomDetentState();
  let frozen: string | undefined;
  const snapshot = () => JSON.stringify([board.saves, board.getData(), [...board.selection].map(n => n.id), board.x, board.y, board.scale]);
  function undecorated() {
    for (const { nodeEl: el } of board.nodes.values()) {
      assert(!el.dataset.cpShape && !el.querySelector(".cp-shape"));
      for (const cls of ["cp-sticky", "cp-locked", "cp-hidden"]) assert(!el.hasClass(cls), cls);
    }
  }
  function clean() {
    undecorated();
    assert.equal(LiveEdge.prototype.updatePath, wrapper);
  }
  function unload() {
    plugin.unload();
    clean();
    frozen = snapshot();
  }
  async function reload() {
    if (frozen === undefined) unload();
    assert.equal(snapshot(), frozen);
    frozen = undefined;
    plugin = new Plugin(app, {} as never);
    await plugin.onload();
    assert(ctl());
    assert(board.nodes.get("a")!.nodeEl.querySelector(".cp-shape"));
  }
  async function drain() {
    host.flush();
    await vault.read(main);
    host.win.frame();
    await Promise.resolve();
  }
  const promoted = new Map<string, string>();
  const extensions = new Map<string, string>();
  function check() {
    if (frozen !== undefined) { clean(); assert.equal(snapshot(), frozen); }
    for (const [p, value] of protectedFiles) assert.equal(host.files.get(p), value, p);
    for (const [p, body] of bodies) assert.equal(frontmatter(host.text(p)).body, body);
    for (const [p, text] of promoted) {
      const note = compact(frontmatter(host.text(p)).body);
      const [first, ...rest] = text.split("\n");
      const start = note.indexOf(compact(first));
      assert(start >= 0 && note.slice(start + compact(first).length).includes(compact(rest.join(""))), p);
    }
    assert([board.x, board.y, board.scale, detent.detentBudget, detent.lastTime].every(Number.isFinite));
    assert(board.scale > 0);
    for (const n of board.nodes.values()) assert([n.x, n.y, n.width, n.height].every(Number.isFinite));
    const before = calls;
    board.edges.get("e")!.render();
    assert.equal(calls, before + 1);
    const seen = new Set<string>();
    assert(host.files.has(main.path) && host.files.has(bridge.path));
    assert(parseDrawingSvg(host.text(svg.path))?.every(s => s.points.every(p => [p.x, p.y].every(Number.isFinite))));
    for (const [p, raw] of host.files) {
      if (!bodies.has(p) && !p.endsWith(".canvas") && p !== svg.path && !protectedFiles.has(p)) protectedFiles.set(p, raw);
      if (!p.endsWith(".canvas") || broken.includes(p)) continue;
      const doc = JSON.parse(String(raw));
      const ids = new Set<string>();
      const nodeIds = new Set<string>();
      for (const kind of ["nodes", "edges"]) {
        for (const item of doc[kind]) {
          assert(item.id && !ids.has(item.id), p + " duplicate " + item.id);
          ids.add(item.id);
          if (kind === "nodes") {
            nodeIds.add(item.id);
            assert(typeof item.type === "string" && item.type.trim());
            assert([item.x, item.y, item.width, item.height].every(Number.isFinite));
            assert(item.width > 0 && item.height > 0);
          } else {
            assert(nodeIds.has(item.fromNode) && nodeIds.has(item.toNode));
          }
        }
      }
      if (p !== main.path && p !== bridge.path) continue;
      assert.deepEqual(doc.vendor, initial.vendor);
      const first = doc.nodes.find((n: typeof card) => n.id === "a");
      assert.equal(first.privateNode, seed);
      assert(first.cpLocked && first.cpSticky && first.cpShape === "ellipse");
      assert.equal(doc.edges.find((e: typeof edge) => e.id === "e")?.cpPath, "straight");
      assert.equal(doc.edges.find((e: typeof edge) => e.id === "e")?.privateEdge, seed);
      for (const item of [...doc.nodes, ...doc.edges]) {
        const key = p + ":" + item.id;
        seen.add(key);
        if (extensions.has(key)) assert.equal(JSON.stringify(item.vendorData), extensions.get(key));
        if (item.vendorData) extensions.set(key, JSON.stringify(item.vendorData));
      }
    }
    for (const key of extensions.keys()) assert(seen.has(key), key);
  }

  const operations = {
    async create() {
      const old = new Set(host.files.keys());
      const leaves = host.leaves;
      await plugin.createCanvas();
      assert(!old.has(host.leaves[0].view.file.path));
      undecorated();
      host.leaves = leaves;
      host.workspace.trigger("layout-change");
    },
    async detach() {
      const leaves = host.leaves;
      let before = "";
      const off = vault.on("modify", f => {
        if (f !== main) return;
        host.leaves = [];
        host.workspace.trigger("layout-change");
        undecorated();
        before = snapshot();
      });
      host.mode = pick(["sync", "microtask"] as const);
      assert(await plugin.applyCanvasPatch(main.path, host.text(main.path)));
      off();
      assert(before);
      undecorated();
      assert.equal(snapshot(), before);
      host.leaves = leaves;
      host.workspace.trigger("layout-change");
    },
    async lateWrite() {
      const op = pick(["create", "append", "patch"]);
      host.interrupt = { op: op === "create" ? "create" : "process", run: unload };
      if (op === "create") {
        await plugin.createCanvas();
        assert.equal(host.leaves[0].view.file, main);
      } else if (op === "append") {
        await plugin.appendNodesToCanvas(main.path, sample, { focus: false });
      } else {
        const doc = JSON.parse(host.text(main.path));
        doc.nodes[0].text = "late " + step;
        await plugin.applyCanvasPatch(main.path, JSON.stringify(doc));
      }
      assert(!host.interrupt);
    },
    async reject() {
      const p = pick(broken);
      const before = host.mtimes.get(p);
      assert.equal(await plugin.appendNodesToCanvas(p, sample, { focus: false }), false);
      assert.equal(await plugin.applyCanvasPatch(p, patch), false);
      assert.equal(host.mtimes.get(p), before);
    },
    async bridge() {
      const leaves = host.leaves;
      const live = int(2) ? host.open(bridge) : null;
      const p = bridge.path;
      const old = JSON.parse(host.text(p));
      const vendorData = { seed, step };
      const extension = { ["vendor-" + step]: { seed, values: [0, false, null] } };
      if (int(2)) {
        const nodes = [
          ...sample.nodes.map(n => ({ ...n, vendorData, x: NaN, y: Infinity, width: -step, height: 0 })),
          { id: "missing", type: pick(["link", "file", "text", " "]) },
        ];
        assert(await plugin.appendNodesToCanvas(p, { ...extension, nodes, edges: [{ ...edge, vendorData }, { ...edge, toNode: "missing" }] }, { focus: false }));
        const doc = JSON.parse(host.text(p));
        assert.equal(doc.nodes.length, old.nodes.length + 2);
        assert.equal(doc.edges.length, old.edges.length + 1);
        assert.deepEqual(doc.nodes.at(-1).vendorData, vendorData);
        assert.deepEqual(doc.edges.at(-1).vendorData, vendorData);
        assert.equal(doc.edges.at(-1).fromNode, doc.nodes.at(-2).id);
      } else {
        const { nodes, edges } = old;
        for (const item of [...nodes, ...edges]) {
          delete item.vendorData;
          delete item.privateNode;
          delete item.privateEdge;
        }
        const invalid = int(7);
        if (invalid === 1) nodes.push(card);
        if (invalid === 2) edges.push(edge);
        if (invalid === 3) edges.push({ ...edge, id: card.id });
        if (invalid === 4) nodes[0] = { id: card.id };
        if (invalid === 5) edges[0].toNode = "missing";
        if (invalid === 6) nodes[0] = { ...card, ...pick(invalidPayloads) };
        const raw = host.text(p);
        assert.equal(await plugin.applyCanvasPatch(p, JSON.stringify({ ...extension, nodes, edges })), !invalid);
        if (invalid) assert.equal(host.text(p), raw);
      }
      if (live) {
        const doc = JSON.parse(host.text(p));
        assert.equal(live.nodes.size, doc.nodes.length);
        assert.equal(live.edges.size, doc.edges.length);
        assert.equal(live.nodes.get("a")!.unknownData.privateNode, seed);
        live.requestSave();
        assert.deepEqual(JSON.parse(host.text(p)), doc, "live save must retain the entire merged graph and extensions");
        host.leaves = leaves;
        host.workspace.trigger("layout-change");
      }
    },
    async latePromotion() {
      const node = board.createTextNode({ pos, size, text: "Title" });
      board.requestSave();
      host.interrupt = { op: "create", run: unload };
      ctl().promoteTextCard(node);
      // The shortcut intentionally returns void. Let its vault continuations finish.
      await new Promise<void>(resolve => setImmediate(resolve));
      assert(!host.interrupt);
    },
    async promote() {
      const indented = pick(["    code()", "\t- nested", "  \tcode"]);
      const text = pick(["Title\n\n" + indented, "Title", "Title\nbody\nnext", "🚀".repeat(77), '/:*?"<>|', "# Long\n🚀", "  \t "]);
      const { title, body } = extractNoteTitleAndBody(text);
      assert(compact(title + body).includes(compact(text)));
      const n = board.createTextNode({ pos, size, text });
      const vendorData = { seed, step };
      n.unknownData.vendorData = vendorData;
      createEdge(c, board.nodes.get("a")!, "right", n, "left", { vendorData });
      const old = new Set(host.files.keys());
      const result = await promoteTextCardToNote(app, c, main.path, n, ctl().scope);
      assert(result?.file && !old.has(result.file.path));
      if (text.endsWith(indented)) assert(host.text(result.file.path).includes("\n" + indented + "\n"));
      assert.deepEqual(result.unknownData.vendorData, vendorData);
      assert.deepEqual([...board.edges.values()].find(e => e.to.node === result)?.unknownData.vendorData, vendorData);
      promoted.set(result.file.path, text);
      protectedFiles.set(result.file.path, host.text(result.file.path));
    },
    async outline() {
      const [root] = pasteMarkdownOutlineToCanvas(c, parseMarkdownOutline("- Root\n  - Item " + step), pos);
      board.selectOnly(root);
      const old = board.nodes.size;
      ctl().onGrowChild();
      ctl().onGrowSibling();
      assert.equal(board.nodes.size, old + 2);
      board.selectOnly(root);
      ctl().onQuickTreeArrange();
      host.clipboard = "";
      await copySelectionSubtreeOutline(c);
      assert(host.clipboard.includes("Item " + step));
      const rects = pasteMarkdownOutlineToCanvas(c, parseMarkdownOutline(host.clipboard), pos);
      assert.equal(rects.length, 4);
      const positions = arrangeCanvasRectsColumn(rects, { maxPerColumn: 2 + int(3) });
      for (const n of rects) n.moveTo(positions.get(n.id)!);
      c.requestSave();
    },
    async drawing() {
      const strokes = [stroke(), stroke()];
      const selected = lassoSelect(strokes, [{ x: -1, y: -1 }, { x: 101, y: -1 }, { x: 101, y: 101 }, { x: -1, y: 101 }]);
      assert.equal(selected.length, 2);
      const moved = translateStrokes(strokes, int(30), -int(30));
      moved[selected[0]].color = "#aabbcc";
      assert(eraseAt(moved, moved[0].points[0], 4).length < 2);
      const out = strokesToSvg(moved)!;
      assert.deepEqual(parseDrawingSvg(out.svg), translateStrokes(moved, -out.bbox.minX, -out.bbox.minY));
      const controller = ctl();
      await controller.enterDraw(trap);
      assert(!controller.isDrawing);
      const mode = pick(["read", "modify", "cancel", "commit", "new"]);
      if (mode === "read" || mode === "modify") host.interrupt = { op: mode, run: unload };
      await controller.enterDraw(mode === "new" ? undefined : drawing);
      if (mode !== "read") {
        assert(controller.isDrawing);
        const draw = (controller as unknown as { draw: {
          strokes: Stroke[]; layer: { trigger(type: string, e: unknown): void };
          selected: Set<number>; color: string; recolorSelection(): void;
        } }).draw;
        const pen = { pointerId: 1, pointerType: "pen", clientX: 200, clientY: 100, preventDefault() {} };
        draw.layer.trigger("pointerdown", pen);
        draw.layer.trigger("pointermove", { ...pen, clientX: Infinity });
        draw.layer.trigger("pointerup", pen);
        assert(draw.strokes.every(s => s.points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))));
        draw.selected.add(0);
        draw.color = "#123456";
        draw.recolorSelection();
        assert.equal(draw.strokes[0].color, draw.color);
        draw.strokes.push(...moved);
        const old = host.text(svg.path);
        await controller.exitDraw(mode !== "cancel");
        if (mode === "cancel") assert.equal(host.text(svg.path), old);
        if (mode === "commit") assert.notEqual(host.text(svg.path), old);
        if (mode === "new") assert([...board.nodes.values()].some(n => n.file?.basename.startsWith("Drawing ")));
      }
      assert(!host.interrupt);
      assert(parseDrawingSvg(host.text(svg.path)));
    },
    async media() {
      const { creator } = ctl() as unknown as { creator: { fileInput: { files: unknown[] }; importFromDevice(): Promise<void> } };
      creator.fileInput.files = [{ name: "media.png", arrayBuffer: async () => new Uint8Array([seed, step]).buffer }];
      const old = board.nodes.size;
      const stop = int(2);
      if (stop) host.interrupt = { op: pick(["attachment", "createBinary"]), run: unload };
      await creator.importFromDevice();
      assert(!host.interrupt);
      assert.equal(board.nodes.size, old + Number(!stop));
    },
    async summary() {
      const path = pick([...bodies.keys()]);
      const summary = int(2) ? "café\n 🚀 " + step : " ";
      const clean = await saveNoteSummary(app, app.vault.getFileByPath(path)!, summary);
      assert.equal(clean, summary.trim().replace(/\s+/g, " "));
      const fm = frontmatter(host.text(path));
      assert.equal(fm.fields.summary, clean || undefined);
      if (path === "meta.md") assert.deepEqual(fm.fields.tags, ["tag"]);
    },
    async export() {
      const old = new Set(host.files.keys());
      const format = pick(["svg", "png", "pdf"] as const);
      const f = await exportCanvas(app, c, format);
      assert(f && !old.has(f.path) && f.extension === format && f.stat.size);
      protectedFiles.set(f.path, host.files.get(f.path)!);
    },
    async scene() {
      const f = await vault.create("Scene.canvas", patch);
      const list = addScene([], { ...pos, zoom: random() }, "First");
      plugin.setScenes(f.path, list);
      const updated = updateScene(plugin.getScenes(f.path), list[0].id, { name: "Next" });
      plugin.setScenes(f.path, updated);
      plugin.settings.showGrid = !!int(2);
      const grid = plugin.settings.showGrid;
      await plugin.saveSettings();
      await reload();
      assert.equal(plugin.settings.showGrid, grid);
      assert.deepEqual(plugin.getScenes(f.path), updated);
      await vault.rename(f, "Moved.canvas");
      await drain();
      assert.deepEqual(plugin.getScenes("Scene.canvas"), []);
      assert.deepEqual(plugin.getScenes(f.path), updated);
      plugin.setScenes(f.path, removeScene(updated, list[0].id));
      assert.deepEqual(plugin.getScenes(f.path), []);
      plugin.setScenes(f.path, updated);
      await vault.delete(f);
      await drain();
      assert.deepEqual(plugin.getScenes(f.path), []);
      assert(!JSON.parse(host.data).scenes[f.path]);
    },
    async corrupt() {
      host.data = pick(["{", "null", '{"settings":{"drawingFolder":42},"scenes":{"bad":[false]}}']);
      await reload();
      assert.equal(typeof plugin.settings.drawingFolder, "string");
      assert.deepEqual(plugin.getScenes("bad"), []);
    },
    async lifecycle() {
      if (int(2)) {
        unload();
        LiveEdge.prototype.updatePath = native;
        wrapper = wrap();
        await reload();
      } else {
        let ran = false;
        const outer = host.wrapEdges(() => { ran = true; });
        plugin.unload();
        assert.equal(LiveEdge.prototype.updatePath, outer);
        board.edges.get("e")!.render();
        assert(ran);
        LiveEdge.prototype.updatePath = wrapper;
        clean();
        frozen = snapshot();
        await reload();
      }
    },
    keyboard() {
      host.atlas = !!int(2);
      const before = host.reveals.length;
      let prevented = 0;
      host.win.trigger("keydown", { key: "ArrowLeft", altKey: true, preventDefault: () => prevented++, stopPropagation() {} });
      assert.equal(prevented, Number(host.atlas));
      assert.equal(host.reveals.length, before + prevented);
      (ctl() as unknown as { mainToolbar: { layoutChrome(): void } }).mainToolbar.layoutChrome();
    },
    gesture() {
      const delta = () => pick([NaN, Infinity, -Infinity, 0, 1e12, -1e12, random() * 10]);
      for (let i = 0; i < 64; i++) board.wrapperEl.trigger("wheel", {
        deltaX: delta(), deltaY: delta(), ctrlKey: !!int(2), deltaMode: int(3), timeStamp: step * 100 + i,
        clientX: int(800), clientY: int(600), preventDefault() {}, stopPropagation() {},
      });
      host.win.frame();
      assert([board.x, board.y, board.scale].every(Number.isFinite));
      const touch = (type: string, pointerId: number, clientX: number) => {
        const target = type === "pointerdown" ? board.wrapperEl : host.win;
        target.trigger(type, { type, pointerId, pointerType: "touch", button: 0, clientX, clientY: 100,
          preventDefault() {}, stopPropagation() {} });
      };
      touch("pointerdown", 1, 100);
      touch("pointerdown", 2, 160);
      touch("pointermove", 1, delta());
      touch("pointerup", 2, 160);
      touch("pointermove", 1, delta());
      touch("pointerup", 1, 110);
      const state = beginCanvasPinch(c, [pos, { x: 90, y: 90 }])!;
      applyCanvasPinch(c, state, [pos, { x: delta(), y: delta() }]);
    },
    camera() {
      const result = applyZoomDetent(pick([board.scale, 0.99, NaN, Infinity]),
        pick([NaN, Infinity, 0, 1e300, 1.012, 0.99]), pick([step, NaN, Infinity]), detent);
      assert(Number.isFinite(result.scale) && result.scale > 0);
      detent = result.nextState;
    },
  };
  try {
    const schedule = mulberry32(seed ^ 0x91ab);
    host.delay = async () => { if (schedule() < 0.5) await Promise.resolve(); };
    await reload();
    const keys = Object.keys(operations) as (keyof typeof operations)[];
    const bag: typeof keys = [];
    for (; step < steps; step++) {
      if (frozen !== undefined) await reload();
      host.mode = pick(["sync", "microtask", "delayed", "during-next-read"] as const);
      if (!bag.length) bag.push(...keys);
      const [key] = bag.splice(int(bag.length), 1);
      action = key;
      await operations[key]();
      await drain();
      check();
    }
    if (frozen === undefined) unload();
    await drain();
    check();
  } catch (error) {
    throw Object.assign(new Error("Seed " + seed + " step " + step + " " + action + " " + host.mode + " — " + String(error)), { cause: error });
  } finally {
    LiveEdge.prototype.updatePath = native;
    vi.unstubAllGlobals();
  }
});
