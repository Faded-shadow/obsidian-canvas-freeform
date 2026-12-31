import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
  getLanguage: () => "zh",
  normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, ""),
  Modal: class {},
  Notice: class {},
  Setting: class {},
  TFile: class {},
}));

import type { App, TFile } from "obsidian";
import {
  adjacentSpot,
  canvasDirectedEdges,
  edgeNear,
  ensureVaultFolder,
  openSpotFrom,
  uniqueNewFilePath,
  uniqueVaultPath,
} from "../src/canvas-api";
import type { Canvas, CanvasEdge, CanvasNode } from "../src/canvas-types";
import { DEFAULT_SETTINGS } from "../src/core/state-model";
import { sanitizeSummaryText, saveNoteSummary } from "../src/ui/summary-edit-modal";

function fakeNode(id: string, x: number, y: number, width = 200, height = 100, group = false): CanvasNode {
  return {
    id,
    x,
    y,
    width,
    height,
    nodeEl: { hasClass: (cls: string) => group && cls === "canvas-node-group" } as unknown as HTMLElement,
    getBBox: () => ({ minX: x, minY: y, maxX: x + width, maxY: y + height }),
  } as unknown as CanvasNode;
}

describe("Canvas Freeform domain contracts & canonical helpers", () => {
  it("exposes stable default plugin settings aligned with trackpad & summary-card ergonomics", () => {
    expect(DEFAULT_SETTINGS.wheelMode).toBe("auto");
    expect(DEFAULT_SETTINGS.trackpadFeelPreset).toBe("pg-linear-calm");
    expect(DEFAULT_SETTINGS.summaryCardMode).toBe(true);
    expect(DEFAULT_SETTINGS.showExternalLinksBadge).toBe(true);
  });

  it("ensures vault folders and generates collision-free numbered file paths", async () => {
    const existing = new Set<string>(["Boards/Untitled canvas.canvas", "Boards/Untitled canvas 1.canvas"]);
    const createFolder = vi.fn(async (dir: string) => {
      existing.add(dir);
    });
    const app = {
      vault: {
        getAbstractFileByPath: (p: string) => (existing.has(p) ? { path: p } : null),
        createFolder,
        adapter: { exists: async (p: string) => existing.has(p) },
      },
      fileManager: {
        getNewFileParent: () => ({ path: "Boards" }),
      },
    } as unknown as App;

    expect(await ensureVaultFolder(app, "Drawings\\2026")).toBe("Drawings/2026");
    expect(createFolder).toHaveBeenCalledTimes(1);
    expect(await ensureVaultFolder(app, "Drawings/2026")).toBe("Drawings/2026");
    expect(createFolder).toHaveBeenCalledTimes(1);

    expect(await uniqueNewFilePath(app, "Notes/A.md", "Untitled canvas", "canvas")).toBe("Boards/Untitled canvas 2.canvas");
    expect(await uniqueVaultPath(app, "Exports/Diagram", "svg")).toBe("Exports/Diagram.svg");
  });

  it("steps past overlapping non-group cards while ignoring enclosing groups", () => {
    const n1 = fakeNode("n1", 0, 0, 200, 100);
    const blocker = fakeNode("n2", 300, 0, 200, 100);
    const group = fakeNode("g1", -50, -50, 900, 600, true);
    const canvas = { nodes: new Map([["n1", n1], ["n2", blocker], ["g1", group]]) } as unknown as Canvas;

    const adj = adjacentSpot(canvas, n1.getBBox(), "right", { width: 200, height: 100 }, 100);
    expect(adj).toEqual({ x: 300, y: 140 });

    const stepped = openSpotFrom(canvas, { x: 300, y: 0 }, { width: 200, height: 100 }, { x: 0, y: 136 });
    expect(stepped).toEqual({ x: 300, y: 136 });
  });

  it("projects directed edge refs and finds nearest rendered edge via @spatial-atlas/engine", () => {
    const n1 = fakeNode("a", 0, 0);
    const n2 = fakeNode("b", 400, 0);
    const edge: CanvasEdge = {
      id: "e1",
      from: { node: n1, side: "right", end: "none" },
      to: { node: n2, side: "left", end: "arrow" },
      path: { display: { getTotalLength: () => 0 } as unknown as SVGPathElement, interaction: {} as SVGPathElement },
      bezier: { from: { x: 200, y: 50 }, to: { x: 400, y: 50 }, cp1: { x: 260, y: 50 }, cp2: { x: 340, y: 50 }, path: "" },
    } as unknown as CanvasEdge;
    const canvas = { edges: new Map([["e1", edge]]) } as unknown as Canvas;

    expect(canvasDirectedEdges(canvas)).toEqual([{ from: "a", to: "b" }]);
    expect(edgeNear(canvas, { x: 300, y: 58 }, 12)?.id).toBe("e1");
    expect(edgeNear(canvas, { x: 300, y: 90 }, 12)).toBeNull();
  });

  it("sanitizes multiline summary text and sets or deletes frontmatter.summary", async () => {
    expect(sanitizeSummaryText("  第一行\r\n\n  第二行   ")).toBe("第一行 第二行");
    const fm: Record<string, unknown> = { type: "note" };
    const app = {
      fileManager: {
        processFrontMatter: vi.fn(async (_file: TFile, fn: (frontmatter: Record<string, unknown>) => void) => fn(fm)),
      },
    } as unknown as App;
    const file = { path: "Notes/TCP.md", basename: "TCP" } as unknown as TFile;

    expect(await saveNoteSummary(app, file, "  可靠字节流\n核心机制 ")).toBe("可靠字节流 核心机制");
    expect(fm["summary"]).toBe("可靠字节流 核心机制");

    expect(await saveNoteSummary(app, file, "   \n  ")).toBe("");
    expect("summary" in fm).toBe(false);
  });
});
