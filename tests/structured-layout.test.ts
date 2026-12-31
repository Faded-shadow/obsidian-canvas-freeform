import { describe, expect, it } from "vitest";
import { arrangeCanvasRectsColumn, arrangeCanvasRectsTree, LayoutRect } from "../src/core/structured-layout";

function overlaps(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

describe("Canvas Freeform structured layout", () => {
  it("arranges directed tree with heterogeneous sizes without overlap and handles cycles", () => {
    const rects: LayoutRect[] = [
      { id: "root", x: 100, y: 100, width: 300, height: 140, label: "Root" },
      { id: "c1", x: 120, y: 110, width: 260, height: 180, label: "Child 1" },
      { id: "c2", x: 130, y: 120, width: 240, height: 120, label: "Child 2" },
      { id: "g1", x: 140, y: 130, width: 220, height: 100, label: "Grandchild" },
      { id: "iso", x: 150, y: 140, width: 200, height: 100, label: "Isolated" },
    ];
    const edges = [
      { from: "root", to: "c1" },
      { from: "root", to: "c2" },
      { from: "c1", to: "g1" },
      { from: "g1", to: "root" }, // cycle back-edge
    ];
    const origCx = rects.reduce((s, r) => s + r.x + r.width / 2, 0) / rects.length;
    const origCy = rects.reduce((s, r) => s + r.y + r.height / 2, 0) / rects.length;

    const placed = arrangeCanvasRectsTree(rects, edges, { gapX: 80, gapY: 30 });
    expect(placed.size).toBe(rects.length);
    const boxes = rects.map((r) => ({ ...r, ...placed.get(r.id)! }));
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(overlaps(boxes[i], boxes[j])).toBe(false);
      }
    }
    const rootBox = boxes.find((b) => b.id === "root")!;
    const c1Box = boxes.find((b) => b.id === "c1")!;
    const g1Box = boxes.find((b) => b.id === "g1")!;
    expect(c1Box.x).toBeGreaterThan(rootBox.x + rootBox.width);
    expect(g1Box.x).toBeGreaterThan(c1Box.x + c1Box.width);

    const newCx = boxes.reduce((s, r) => s + r.x + r.width / 2, 0) / boxes.length;
    const newCy = boxes.reduce((s, r) => s + r.y + r.height / 2, 0) / boxes.length;
    expect(Math.abs(newCx - origCx)).toBeLessThan(2);
    expect(Math.abs(newCy - origCy)).toBeLessThan(2);
  });

  it("arranges cards into ordered non-overlapping columns preserving centroid", () => {
    const rects: LayoutRect[] = [
      { id: "a", x: 0, y: 200, width: 240, height: 100, label: "1" },
      { id: "b", x: 10, y: 10, width: 260, height: 120, label: "2" },
      { id: "c", x: 20, y: 400, width: 220, height: 110, label: "3" },
      { id: "d", x: 30, y: 100, width: 250, height: 130, label: "4" },
      { id: "e", x: 40, y: 300, width: 240, height: 90, label: "5" },
    ];
    const origCx = rects.reduce((s, r) => s + r.x + r.width / 2, 0) / rects.length;
    const origCy = rects.reduce((s, r) => s + r.y + r.height / 2, 0) / rects.length;

    const placed = arrangeCanvasRectsColumn(rects, { maxPerColumn: 2, gapX: 50, gapY: 24 });
    const boxes = rects.map((r) => ({ ...r, ...placed.get(r.id)! }));
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(overlaps(boxes[i], boxes[j])).toBe(false);
      }
    }
    // b (y=10) should be above d (y=100) in column 1, and a (y=200) starts column 2
    const bBox = boxes.find((b) => b.id === "b")!;
    const dBox = boxes.find((b) => b.id === "d")!;
    const aBox = boxes.find((b) => b.id === "a")!;
    expect(bBox.x).toBe(dBox.x);
    expect(bBox.y).toBeLessThan(dBox.y);
    expect(aBox.x).toBeGreaterThan(bBox.x + bBox.width);

    const newCx = boxes.reduce((s, r) => s + r.x + r.width / 2, 0) / boxes.length;
    const newCy = boxes.reduce((s, r) => s + r.y + r.height / 2, 0) / boxes.length;
    expect(Math.abs(newCx - origCx)).toBeLessThan(2);
    expect(Math.abs(newCy - origCy)).toBeLessThan(2);
  });
});
