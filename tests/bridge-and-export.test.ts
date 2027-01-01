import type { App } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { appendCanvasPayload, mergeCanvasPatch, parseExistingCanvasDocument, serializeCanvasDocument } from "../src/core/canvas-model";
import { canvasToSvg } from "../src/core/export-svg";
import { jpegToPdf } from "../src/core/pdf";
import { SHAPES, shapeMarkup, shapeSvgElement, type ShapeKind } from "../src/core/shapes";
import { hasNotestrand, openNotestrandCapture } from "../src/interop/notestrand-bridge";
import { hasSpatialAtlas, revealInSpatialAtlas } from "../src/interop/spatial-atlas-bridge";

describe("Spatial Atlas bridge", () => {
  const path = "Notes/一张卡片.md";
  function setup(plugin?: { revealPath?: (p: string) => Promise<boolean>; isProviderEnabled?: (id: string) => boolean }) {
    const getPlugin = vi.fn((id: string) => id === "spatial-atlas" ? plugin : undefined);
    const trigger = vi.fn();
    const app = { plugins: { getPlugin }, workspace: { trigger } } as unknown as App;
    return { app, trigger };
  }

  it.each([true, false])("returns the direct revealPath result (%s) without also sending an event", async (result) => {
    const revealPath = vi.fn().mockResolvedValue(result);
    const { app, trigger } = setup({ revealPath });
    expect(hasSpatialAtlas(app)).toBe(true);
    expect(await revealInSpatialAtlas(app, path)).toBe(result);
    expect(revealPath.mock.calls).toEqual([[path]]);
    expect(trigger).not.toHaveBeenCalled();
  });

  it.each([undefined, {}])("falls back to an unacknowledged workspace event without a direct API (%j)", async (plugin) => {
    const { app, trigger } = setup(plugin);
    expect(hasSpatialAtlas(app)).toBe(plugin !== undefined);
    expect(await revealInSpatialAtlas(app, path)).toBe(false);
    expect(trigger.mock.calls).toEqual([["spatial-atlas:reveal", { path }]]);
  });

  it("respects Spatial Atlas provider opt-out without calling revealPath or firing fallback events", async () => {
    const revealPath = vi.fn().mockResolvedValue(true);
    const isProviderEnabled = vi.fn((id: string) => id === "notestrand");
    const { app, trigger } = setup({ revealPath, isProviderEnabled });
    expect(hasSpatialAtlas(app)).toBe(false);
    expect(await revealInSpatialAtlas(app, path)).toBe(false);
    expect(isProviderEnabled).toHaveBeenCalledWith("canvas-freeform");
    expect(revealPath).not.toHaveBeenCalled();
    expect(trigger).not.toHaveBeenCalled();

    isProviderEnabled.mockImplementation((id: string) => id === "canvas-freeform");
    expect(hasSpatialAtlas(app)).toBe(true);
    expect(await revealInSpatialAtlas(app, path)).toBe(true);
    expect(revealPath).toHaveBeenCalledWith(path);
  });
});

describe("Notestrand bridge & canvas payload merge", () => {
  it("delegates quick capture options to Notestrand when loaded", () => {
    const openQuickCapture = vi.fn();
    const plugin = { openQuickCapture };
    const app = { plugins: { getPlugin: (id: string) => id === "notestrand" ? plugin : undefined } } as unknown as App;
    expect(hasNotestrand(app)).toBe(true);
    expect(openNotestrandCapture(app, { referencePath: "02-学习日记/A.md" })).toBe(true);
    expect(openQuickCapture).toHaveBeenCalledWith({ referencePath: "02-学习日记/A.md" });
  });

  it("enforces required payloads on read, replacement and append", () => {
    const geometry = { x: 1, y: 2, width: 3, height: 4 };
    const existing = { nodes: [{ ...geometry, id: "a", type: "text", text: "keep" }], edges: [] };
    for (const fields of [
      { type: "" }, { type: " \t" }, { type: "text" }, { type: "text", text: false },
      { type: "file" }, { type: "file", file: "  " }, { type: "file", file: 12 },
      { type: "link" }, { type: "link", url: "" }, { type: "link", url: [] },
      { type: "group", label: null }, { type: "group", label: 0 },
    ]) {
      const node = { ...geometry, id: "a", ...fields };
      const raw = JSON.stringify({ nodes: [node], edges: [] });
      expect(() => parseExistingCanvasDocument(raw)).toThrow(SyntaxError);
      expect(() => mergeCanvasPatch(existing, raw)).toThrow(SyntaxError);
      const result = appendCanvasPayload(existing, {
        nodes: [node, { id: "b", type: "text", text: "" }],
        edges: [{ fromNode: "a", toNode: "b" }],
      });
      expect(result.addedNodeIds).toEqual(["b"]);
      expect(result.addedEdges).toEqual([]);
      expect(result.doc.nodes[0]).toEqual(existing.nodes[0]);
    }
  });

  it("round-trips empty text, optional group labels, files, links and custom node data", () => {
    const nodes = [
      { type: "text", text: "" }, { type: "group" }, { type: "group", label: "" },
      { type: "file", file: "Notes/A.md" }, { type: "link", url: "https://example.org" },
      { type: "vendor-card", extra: { nested: true } },
    ].map((node, i) => ({ ...node, id: String(i), x: i, y: 0, width: 100, height: 50 }));
    const doc = { nodes, edges: [{ id: "e", fromNode: "0", toNode: "5" }] };
    const raw = serializeCanvasDocument(doc);
    expect(parseExistingCanvasDocument(raw)).toEqual(doc);
    expect(mergeCanvasPatch(doc, raw)).toEqual(doc);
    expect(appendCanvasPayload({ nodes: [], edges: [] }, doc).doc).toEqual(doc);
    expect(() => parseExistingCanvasDocument('{"nodes":[{"type":"custom","id":"a"}]}')).toThrow(SyntaxError);
  });

  it("rejects replacement stubs, invalid geometry and endpoints outside the replacement", () => {
    const node = { id: "n", type: "text", text: "keep", x: 1, y: 2, width: 3, height: 4 };
    const existing = { nodes: [node, { ...node, id: "removed" }], edges: [] };
    const before = serializeCanvasDocument(existing);
    for (const invalid of [{ type: " " }, { type: 1 }, { x: null }, { y: "2" }, { width: 0 }, { height: -1 }]) {
      expect(() => mergeCanvasPatch(existing, JSON.stringify({ nodes: [{ ...node, ...invalid }], edges: [] }))).toThrow(SyntaxError);
    }
    for (const endpoint of ["removed", "e", "", 1, null, undefined]) {
      const edges = [{ id: "e", fromNode: endpoint, toNode: "n" }];
      expect(() => mergeCanvasPatch(existing, JSON.stringify({ nodes: [node], edges }))).toThrow(SyntaxError);
    }
    expect(() => mergeCanvasPatch(existing, '{"nodes":[{"id":"n"}],"edges":[]}')).toThrow(SyntaxError);
    expect(serializeCanvasDocument(existing)).toBe(before);
  });

  it("sanitizes appended geometry and only connects resulting nodes", () => {
    const existing = { nodes: [{ id: "a", type: "text", text: "", x: Number.MAX_VALUE, y: 0, width: Number.MAX_VALUE, height: 1 }], edges: [] };
    const result = appendCanvasPayload(existing, {
      nodes: [
        { id: "b", type: "text", text: "", x: NaN, y: -Infinity, width: 0, height: Infinity },
        { id: "c", type: "text", text: "", x: 1, y: 0, width: -1, height: NaN },
      ],
      edges: [
        { id: "e", fromNode: "a", toNode: "b" },
        { fromNode: "e", toNode: "c" },
        { fromNode: "b", toNode: "missing" },
      ],
    });
    expect(result.addedEdgeIds).toEqual(["e"]);
    expect(Object.values(result.bounds!).every(Number.isFinite)).toBe(true);
    const saved = parseExistingCanvasDocument(serializeCanvasDocument(result.doc));
    expect(saved.nodes.slice(1)).toMatchObject([
      { x: 0, y: 0, width: 280, height: 160 },
      { x: 320, y: 0, width: 280, height: 160 },
    ]);
  });

  it("keeps explicit edge endpoints when an anonymous card occupies the matching index", () => {
    const card = { type: "text", text: "", x: 0, y: 0, width: 100, height: 50 };
    const existing = { nodes: [{ ...card, id: "in-1" }], edges: [] };
    const result = appendCanvasPayload(existing, {
      nodes: [{ ...card, id: "in-1" }, card, { ...card, id: "target" }],
      edges: [{ fromNode: "in-1", toNode: "target" }],
    });
    expect(result.addedNodeIds[0]).not.toBe("in-1");
    expect(result.addedEdges).toMatchObject([{ fromNode: result.addedNodeIds[0], toNode: "target" }]);
  });

  it("remaps incoming edge IDs that collide with existing edges", () => {
    const edge = { id: "e", fromNode: "a", toNode: "b" };
    const nodes = ["a", "b"].map(id => ({ id, type: "group", x: 0, y: 0, width: 1, height: 1 }));
    const result = appendCanvasPayload(parseExistingCanvasDocument(JSON.stringify({ nodes, edges: [edge] })), {
      nodes: [{ id: "c", type: "text", text: "" }], edges: [{ ...edge, toNode: "c" }],
    });
    expect(result.doc.edges[0]).toEqual(edge);
    expect(result.addedEdges[0].id).toBeTruthy();
    expect(result.addedEdges[0].id).not.toBe("e");
    expect(result.addedEdges[0].toNode).toBe("c");
  });

  it("merges incoming nodes cleanly to the right of existing cards and remaps colliding ids", () => {
    const existing = JSON.stringify({
      nodes: [{ id: "n1", type: "text", text: "Existing", x: 0, y: 100, width: 200, height: 100 }],
      edges: [],
    });
    const res = appendCanvasPayload(parseExistingCanvasDocument(existing), {
      nodes: [
        { id: "n1", type: "text", text: "Card 1", x: 0, y: 0, width: 260, height: 140 },
        { id: "n2", type: "text", text: "Card 2", x: 300, y: 0, width: 260, height: 140 },
      ],
      edges: [{ fromNode: "n1", toNode: "n2", label: "接着" }],
    });
    expect(res.doc.nodes).toHaveLength(3);
    expect(res.addedNodes[0].id).not.toBe("n1");
    expect(res.addedNodes[0].x).toBe(280);
    expect(res.addedNodes[0].y).toBe(100);
    expect(res.addedEdges).toHaveLength(1);
    expect(res.addedEdges[0].fromNode).toBe(res.addedNodes[0].id);
    expect(res.addedEdges[0].toNode).toBe("n2");
    expect(res.bounds).toEqual({ minX: 280, minY: 100, maxX: 840, maxY: 240 });
  });
});

describe("SVG export", () => {
  it("renders card variants, escaped labels, and file basenames inside group bounds", () => {
    const box = { x: 0, y: 0, width: 240, height: 60 };
    const svg = canvasToSvg({ nodes: [
      { ...box, id: "plain", type: "text", text: "**A & B**" },
      { ...box, y: 60, id: "sticky", type: "text", text: "Memo", color: "3", cpSticky: true },
      { ...box, y: 120, id: "shape", type: "text", text: "Decision", cpShape: "diamond" },
      { ...box, y: 180, id: "file", type: "file", file: "Folder/Note.md" },
      { ...box, y: 240, id: "link", type: "link", url: "https://example.org" },
      { ...box, height: 300, id: "group", type: "group", label: "<Team>" },
    ], edges: [] }, { padding: 0 });
    expect(svg).toContain('viewBox="0 -24 240 324"');
    expect(svg).toContain("&lt;Team&gt;</text>");
    expect(svg).toContain("A &amp; B</text>");
    expect(svg).toContain('fill="#e0ac00" fill-opacity="0.45"');
    expect(svg).toMatch(/<text [^>]*text-anchor="middle"[^>]*>Memo<\/text>/);
    expect(svg).toContain('<polygon points="120,120 240,150 120,180 0,150"');
    expect(svg).toContain(">Decision</text>");
    expect(svg).toContain(">Note.md</text>");
    expect(svg).not.toContain("Folder/");
    expect(svg).toContain(">https://example.org</text>");
  });

  const nodes = [
    { id: "a", x: 0, y: 0, width: 100, height: 60, type: "text", text: "A" },
    { id: "b", x: 180, y: 60, width: 100, height: 60, type: "text", text: "B" },
  ] satisfies Parameters<typeof canvasToSvg>[0]["nodes"];

  it.each(["curve", "straight", "elbow"] as const)("exports a %s edge between the side anchors", (cpPath) => {
    const edge = { id: "ab", fromNode: "a", toNode: "b", cpPath, label: "A → B" };
    const svg = canvasToSvg({ nodes, edges: [edge] })!;
    const d = /<path d="([^"]+)" fill="none"/.exec(svg)?.[1];
    expect(svg).toContain('marker-end="url(#cp-arrow)"');
    expect(svg).toContain(">A → B</text>");
    if (cpPath === "curve") expect(d).toBe("M100 30 C150 30 130 90 180 90");
    if (cpPath === "straight") expect(d).toBe("M100 30 L180 90");
    if (cpPath === "elbow") {
      expect(d).toMatch(/^M100 30 (?:L[\d.]+ [\d.]+ )+L180 90$/);
      const points = d!.split(/[ML]/).slice(1).map((xy) => xy.trim().split(" ").map(Number));
      for (let i = 1; i < points.length; i++) {
        expect(points[i][0] === points[i - 1][0] || points[i][1] === points[i - 1][1]).toBe(true);
      }
    }
  });
});

describe("shape outlines", () => {
  // Live canvas outlines use normalized SVG markup, not CSS clip paths.
  const outlines: Record<ShapeKind, [string, string]> = {
    rect: ['<rect', 'rx="0"'], rounded: ['<rect', 'rx="16"'],
    ellipse: ['<ellipse', 'cx="60" cy="45" rx="50" ry="25"'],
    diamond: ['<polygon', 'points="60,20 110,45 60,70 10,45"'],
    triangle: ['<polygon', 'points="60,20 110,70 10,70"'],
    hexagon: ['<polygon', 'points="35,20 85,20 110,45 85,70 35,70 10,45"'],
    parallelogram: ['<polygon', 'points="30,20 110,20 90,70 10,70"'],
    star: ['<polygon', 'points="60,21 '],
  };

  it("lists every supported shape exactly once", () => {
    expect([...SHAPES].sort()).toEqual(Object.keys(outlines).sort());
  });
  it.each(SHAPES)("renders the %s outline on canvas and in export coordinates", (kind) => {
    const [tag, geometry] = outlines[kind];
    const live = shapeMarkup(kind);
    expect(live.startsWith(tag)).toBe(true);
    expect(live).toContain('class="cp-shape-outline"');
    const exported = shapeSvgElement(kind, 10, 20, 100, 50, "#abc");
    expect(exported.startsWith(tag)).toBe(true);
    expect(exported).toContain(geometry);
    expect(exported).toContain('stroke="#abc"');
    if (kind === "star") expect(exported.match(/,/g)).toHaveLength(10);
  });
});

describe("JPEG to PDF", () => {
  it("preserves the image bytes and dimensions and terminates with a resolvable PDF trailer", () => {
    const jpeg = Uint8Array.of(0xff, 0xd8, 0x00, 0x80, 0xff, 0xd9);
    const pdf = Buffer.from(jpegToPdf(jpeg, 321, 123));
    const text = pdf.toString("latin1"); // One character per byte for stream and xref offsets.
    expect(text.startsWith("%PDF-1.4\n")).toBe(true);
    expect(text).toContain("/MediaBox [0 0 240.75 92.25]");
    expect(text).toContain("/Subtype /Image /Width 321 /Height 123");
    const header = `/Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`;
    expect(text).toContain(header);
    const start = text.indexOf(header) + header.length;
    expect(pdf.subarray(start, start + jpeg.length)).toEqual(Buffer.from(jpeg));
    const trailer = /trailer\n<< \/Size 6 \/Root 1 0 R >>\nstartxref\n(\d+)\n%%EOF\s*$/.exec(text);
    expect(trailer).not.toBeNull();
    expect(text.slice(Number(trailer![1]))).toMatch(/^xref\n0 6\n/);
  });
});
