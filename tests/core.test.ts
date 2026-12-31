import { describe, expect, it } from "vitest";
import {
  alignRects, distributeRects, facingSide, pinchViewport, pointInPolygon, snapToObjects, toBBox, unionBBox,
} from "../src/core/geometry";
import { arrowAngle, buildEdgePath } from "../src/core/edge-path";
import { addScene, sanitizeScenes, moveScene, nextSceneName, stepIndex } from "../src/core/scenes";
import { eraseAt, lassoSelect, parseDrawingSvg, strokesToSvg, Stroke } from "../src/core/drawing";
import { canvasToSvg, wrapText, plainText } from "../src/core/export-svg";

const r = (id: string, x: number, y: number, width = 100, height = 50) => ({ id, x, y, width, height });

describe("geometry", () => {
  it("aligns to the selection bounds", () => {
    const m = alignRects([r("a", 0, 0), r("b", 200, 30, 50)], "right");
    expect(m.get("a")).toEqual({ x: 150, y: 0 });
    expect(m.get("b")).toEqual({ x: 200, y: 30 });
    const c = alignRects([r("a", 0, 0), r("b", 200, 100)], "vcenter");
    expect(c.get("a")!.y).toBe(50);
    expect(c.get("b")!.y).toBe(50);
  });

  it("distributes equal gaps and keeps the outer items", () => {
    const m = distributeRects([r("a", 0, 0), r("c", 500, 0), r("b", 120, 0)], "h");
    expect(m.get("a")!.x).toBe(0);
    expect(m.get("c")!.x).toBe(500);
    expect(m.get("b")!.x).toBe(250);
    expect(distributeRects([r("a", 0, 0), r("b", 9, 0)], "h").size).toBe(0);
  });

  it("snaps to the nearest edge or center within the threshold", () => {
    const res = snapToObjects(toBBox(r("m", 103, 300)), [toBBox(r("o", 100, 0))], 8);
    expect(res.dx).toBe(-3);
    expect(res.dy).toBe(0);
    expect(res.guides).toEqual([{ axis: "x", at: 100, from: 0, to: 350 }]);
    expect(snapToObjects(toBBox(r("m", 130, 300)), [toBBox(r("o", 100, 0, 10, 10))], 8).guides).toHaveLength(0);
  });

  it("picks the facing side", () => {
    expect(facingSide(toBBox(r("a", 0, 0)), toBBox(r("b", 300, 10)))).toBe("right");
    expect(facingSide(toBBox(r("a", 0, 0)), toBBox(r("b", 0, -300)))).toBe("top");
  });

  it("keeps the pinch anchor under the fingers", () => {
    const v = pinchViewport({ x: 100, y: 100 }, 1, 100, 200, { x: 600, y: 400 }, { x: 500, y: 400 }, 0.1, 4);
    expect(v.scale).toBe(2);
    expect(v.x + (600 - 500) / v.scale).toBe(100);
    expect(pinchViewport({ x: 0, y: 0 }, 1, 100, 10000, { x: 0, y: 0 }, { x: 0, y: 0 }, 0.1, 4).scale).toBe(4);
  });

  it("tests points against polygons and unions boxes", () => {
    const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    expect(pointInPolygon({ x: 5, y: 5 }, sq)).toBe(true);
    expect(pointInPolygon({ x: 15, y: 5 }, sq)).toBe(false);
    expect(unionBBox([])).toBeNull();
  });
});

describe("edge paths", () => {
  it("matches Obsidian's arrow rotation convention", () => {
    expect(arrowAngle({ x: -1, y: 0 })).toBeCloseTo(90);
    expect(arrowAngle({ x: 0, y: 1 })).toBeCloseTo(0);
  });

  it("builds orthogonal elbow routes", () => {
    const p = buildEdgePath("elbow", { x: 0, y: 0 }, "right", { x: 200, y: 100 }, "left", false, true);
    for (let i = 1; i < p.points.length; i++) {
      const a = p.points[i - 1];
      const b = p.points[i];
      expect(a.x === b.x || a.y === b.y).toBe(true);
    }
    expect(p.toAngle).toBeCloseTo(90);
    expect(p.d.endsWith("L189.6 100")).toBe(true);
  });

  it("builds straight lines", () => {
    const p = buildEdgePath("straight", { x: 0, y: 0 }, "right", { x: 100, y: 0 }, "left", false, false);
    expect(p.d).toBe("M0 0 L100 0");
  });
});

describe("scenes", () => {
  it("filters corrupt persisted scene lists without dropping valid scenes", () => {
    const valid = { id: "s", name: "Scene", x: 0, y: -1, zoom: 0 };
    const sized = { ...valid, id: "s2", width: 300, height: 200 };
    for (const bad of [null, "x", [valid], 9]) expect(sanitizeScenes(bad)).toEqual({});
    expect(sanitizeScenes({
      bad: "broken", other: {}, board: [null, valid, {}, { ...valid, id: "" }, { ...valid, name: 1 },
        { ...valid, x: "0" }, { ...valid, y: NaN }, { ...valid, zoom: Infinity },
        { ...valid, width: 0 }, { ...valid, height: -1 }, sized],
    })).toEqual({ board: [valid, sized] });
  });

  it("adds, reorders and steps", () => {
    let list = addScene([], { x: 1, y: 2, zoom: 0 }, "A");
    list = addScene(list, { x: 3, y: 4, zoom: 1 }, "B");
    expect(moveScene(list, list[1].id, -1).map((s) => s.name)).toEqual(["B", "A"]);
    expect(moveScene(list, list[0].id, -1)).toBe(list);
    expect(stepIndex(2, -1, 1)).toBe(0);
    expect(stepIndex(2, 1, 1)).toBe(0);
    expect(stepIndex(2, 0, -1)).toBe(1);
    expect(stepIndex(0, 0, 1)).toBe(-1);
    expect(nextSceneName(list, "Scene")).toBe("Scene 3");
  });
});

describe("drawing", () => {
  const strokes: Stroke[] = [
    { tool: "pen", color: "#000", width: 3, points: [{ x: 10, y: 10 }, { x: 50, y: 10 }] },
    { tool: "marker", color: "#f00", width: 16, points: [{ x: 10, y: 100 }, { x: 60, y: 120 }] },
  ];

  it("round-trips strokes through SVG", () => {
    const out = strokesToSvg(strokes)!;
    expect(out.bbox.minX).toBeCloseTo(10 - 10);
    const back = parseDrawingSvg(out.svg)!;
    expect(back).toHaveLength(2);
    expect(back[0].points[0].x).toBeCloseTo(10 - out.bbox.minX);
    expect(out.svg).toContain("stroke-opacity");
  });

  it("erases touched strokes and lasso-selects enclosed strokes", () => {
    expect(eraseAt(strokes, { x: 30, y: 12 }, 4)).toHaveLength(1);
    const lasso = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }];
    expect(lassoSelect(strokes, lasso)).toEqual([0]);
  });
});

describe("svg export", () => {
  it("wraps text including CJK", () => {
    expect(wrapText("hello world", 60)).toEqual(["hello", "world"]);
    expect(wrapText("中文中文中文", 50).length).toBeGreaterThan(1);
    expect(plainText("# Title\n**bold** [[Note|alias]]")).toBe("Title\nbold alias");
  });

  it("renders nodes, groups and edges", () => {
    const svg = canvasToSvg({
      nodes: [
        { id: "a", type: "text", text: "A & B", x: 0, y: 0, width: 200, height: 100, color: "1" },
        { id: "b", type: "text", text: "B", x: 300, y: 0, width: 200, height: 100, cpShape: "ellipse" } as never,
        { id: "g", type: "group", label: "G", x: -20, y: -20, width: 600, height: 200 },
      ],
      edges: [{ id: "e", fromNode: "a", fromSide: "right", toNode: "b", toSide: "left", label: "go" }],
    })!;
    expect(svg).toContain("A &amp; B");
    expect(svg).toContain("<ellipse");
    expect(svg).toContain('marker-end="url(#cp-arrow)"');
    expect(svg).toContain("#e93147");
    expect(canvasToSvg({ nodes: [], edges: [] })).toBeNull();
  });
});

import { classifyWheelEvent, ZOOM_BUCKET_CAPACITY } from "@spatial-atlas/engine";
import { jpegToPdf } from "../src/core/pdf";
import { resolveDragAction, resolveTapAction, shouldInterceptPointer } from "../src/core/gesture-policy";

describe("pdf", () => {
  it("writes a valid single-page PDF with a correct xref table", () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
    const pdf = jpegToPdf(jpeg, 400, 200);
    const text = new TextDecoder("latin1").decode(pdf);
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("/MediaBox [0 0 300 150]");
    const xref = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(xref, xref + 4)).toBe("xref");
    const offsets = [...text.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    offsets.forEach((o, i) => expect(text.slice(o, o + 7)).toBe(`${i + 1} 0 obj`));
  });
});


describe("elbow routing", () => {
  it("avoids running through the target node", () => {
    const target = { minX: 300, minY: 0, maxX: 500, maxY: 100 };
    const source = { minX: 0, minY: 30, maxX: 200, maxY: 90 };
    const p = buildEdgePath("elbow", { x: 200, y: 60 }, "right", { x: 400, y: 100 }, "bottom", false, true, [source, target]);
    for (let i = 1; i < p.points.length; i++) {
      const a = p.points[i - 1];
      const b = p.points[i];
      const crosses = Math.max(a.x, b.x) > 301 && Math.min(a.x, b.x) < 499 && Math.max(a.y, b.y) > 1 && Math.min(a.y, b.y) < 99;
      expect(crosses).toBe(false);
    }
  });
});

describe("gesture policy", () => {
  const baseIntercept = {
    pointerType: "mouse",
    button: 0,
    tool: "hand" as const,
    mouseGestures: false,
    middleClickPan: true,
    spacePan: false,
    isInteractiveEl: false,
    isNativeHandle: false,
    isEditingNode: false,
    targetKind: "background" as const,
    targetLocked: false,
  };

  it("handles desktop mouse pan mode on empty space, middle button, and Space while keeping native card editing", () => {
    expect(shouldInterceptPointer({ ...baseIntercept, tool: "hand", targetKind: "background" })).toBe(true);
    expect(shouldInterceptPointer({ ...baseIntercept, tool: "hand", targetKind: "node", targetLocked: false })).toBe(false);
    expect(shouldInterceptPointer({ ...baseIntercept, tool: "hand", targetKind: "node", targetLocked: true })).toBe(true);
    expect(shouldInterceptPointer({ ...baseIntercept, tool: "hand", button: 1, targetKind: "node" })).toBe(true);
    expect(shouldInterceptPointer({ ...baseIntercept, tool: "hand", button: 1, middleClickPan: false, targetKind: "node" })).toBe(false);
    expect(shouldInterceptPointer({ ...baseIntercept, tool: "hand", spacePan: true, targetKind: "node" })).toBe(true);
    expect(shouldInterceptPointer({ ...baseIntercept, tool: "hand", button: 2 })).toBe(true);
    expect(shouldInterceptPointer({ ...baseIntercept, tool: "hand", button: 2, rightClickPan: false })).toBe(false);
    expect(shouldInterceptPointer({ ...baseIntercept, tool: "hand", button: 3 })).toBe(false);
    expect(shouldInterceptPointer({ ...baseIntercept, tool: "hand", isEditingNode: true })).toBe(false);
  });

  it("handles desktop mouse select mode marquee and locked cards while keeping native card editing", () => {
    expect(shouldInterceptPointer({ ...baseIntercept, tool: "select", targetKind: "background" })).toBe(true);
    expect(shouldInterceptPointer({ ...baseIntercept, tool: "select", targetKind: "node", targetLocked: true })).toBe(true);
    expect(shouldInterceptPointer({ ...baseIntercept, tool: "select", targetKind: "node", targetLocked: false })).toBe(false);
    expect(shouldInterceptPointer({ ...baseIntercept, tool: "select", targetKind: "node", isNativeHandle: true, mouseGestures: true })).toBe(false);
    expect(shouldInterceptPointer({ ...baseIntercept, tool: "select", spacePan: true, targetKind: "node" })).toBe(true);
  });

  it("unifies drag behavior across hand (with Shift/double-click marquee) and select modes for mouse and touch", () => {
    const baseDrag = {
      pointerType: "mouse",
      button: 0,
      tool: "hand" as const,
      mouseGestures: false,
      spacePan: false,
      longPressed: false,
      doubleClickEmpty: false,
      targetKind: "node" as const,
      targetLocked: false,
      readonly: false,
      shiftKey: false,
      shiftOrMod: false,
    };
    // Mouse in hand mode: empty space pans, Shift/double-click on empty space marquees, middle/Space always pans, unlocked card drags when handled.
    expect(resolveDragAction({ ...baseDrag, tool: "hand", targetKind: "background" })).toEqual({ action: "pan" });
    expect(resolveDragAction({ ...baseDrag, tool: "hand", targetKind: "background", shiftKey: true, shiftOrMod: true })).toEqual({ action: "marquee", additive: false });
    expect(resolveDragAction({ ...baseDrag, tool: "hand", targetKind: "background", doubleClickEmpty: true })).toEqual({ action: "marquee", additive: false });
    expect(resolveDragAction({ ...baseDrag, tool: "hand", button: 1, targetKind: "node" })).toEqual({ action: "pan" });
    expect(resolveDragAction({ ...baseDrag, tool: "hand", spacePan: true, targetKind: "node" })).toEqual({ action: "pan" });
    expect(resolveDragAction({ ...baseDrag, tool: "hand", targetKind: "node" })).toEqual({ action: "drag", additiveSelect: false });
    // Mouse in select mode marquee-selects on empty space (or locked cards) and replaces selection unless Shift/Ctrl is held.
    expect(resolveDragAction({ ...baseDrag, tool: "select", targetKind: "background" })).toEqual({ action: "marquee", additive: false });
    expect(resolveDragAction({ ...baseDrag, tool: "select", targetKind: "background", shiftOrMod: true })).toEqual({ action: "marquee", additive: true });
    expect(resolveDragAction({ ...baseDrag, tool: "select", targetKind: "node", targetLocked: true })).toEqual({ action: "marquee", additive: false });
    expect(resolveDragAction({ ...baseDrag, tool: "select", spacePan: true, targetKind: "background" })).toEqual({ action: "pan" });
    // Touch preserves Freeform one-finger card dragging in hand mode and additive marquee in select mode.
    expect(resolveDragAction({ ...baseDrag, pointerType: "touch", tool: "hand", targetKind: "node" })).toEqual({ action: "drag", additiveSelect: false });
    expect(resolveDragAction({ ...baseDrag, pointerType: "touch", tool: "hand", targetKind: "background" })).toEqual({ action: "pan" });
    expect(resolveDragAction({ ...baseDrag, pointerType: "touch", tool: "select", targetKind: "background" })).toEqual({ action: "marquee", additive: true });
    expect(resolveDragAction({ ...baseDrag, pointerType: "touch", tool: "select", targetKind: "node", targetLocked: true })).toEqual({ action: "marquee", additive: true });
  });

  it("handles tap semantics consistently across mouse, space-pan, and touch", () => {
    const baseTap = {
      pointerType: "mouse",
      tool: "hand" as const,
      spacePan: false,
      targetKind: "node" as const,
      isDouble: false,
      shiftOrMod: false,
    };
    expect(resolveTapAction({ ...baseTap, spacePan: true, targetKind: "node" })).toBe("ignore-pan");
    expect(resolveTapAction({ ...baseTap, tool: "hand", targetKind: "node" })).toBe("select-only-or-edit");
    expect(resolveTapAction({ ...baseTap, tool: "hand", targetKind: "background", isDouble: true })).toBe("bg-double-tap");
    expect(resolveTapAction({ ...baseTap, tool: "select", targetKind: "background", isDouble: true })).toBe("bg-double-tap");
    expect(resolveTapAction({ ...baseTap, tool: "select", targetKind: "node", shiftOrMod: true })).toBe("toggle-select");
    expect(resolveTapAction({ ...baseTap, pointerType: "touch", tool: "hand", targetKind: "node" })).toBe("select-only-or-edit");
    expect(resolveTapAction({ ...baseTap, pointerType: "touch", tool: "select", targetKind: "node" })).toBe("toggle-select");
  });
});

describe("wheel gestures", () => {
  it("classifies pinch zoom, trackpad 2D pan, momentum latch, and discrete mouse wheel", () => {
    const idle = { lastGesture: "none" as const, lastTime: 0 };
    const pinch = classifyWheelEvent({ deltaX: 0, deltaY: -10, deltaMode: 0, ctrlKey: true, metaKey: false, shiftKey: false, timestamp: 100 }, "auto", idle);
    expect(pinch.action).toBe("zoom");
    expect(pinch.zoomFactor).toBeCloseTo(Math.exp(ZOOM_BUCKET_CAPACITY), 10);

    const pan = classifyWheelEvent({ deltaX: 8, deltaY: -12, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, timestamp: 200 }, "auto", idle);
    expect(pan.action).toBe("pan");
    expect(pan.panDx).toBeCloseTo(-8 * 0.35);
    expect(pan.panDy).toBeCloseTo(12 * 0.35);

    const latch = classifyWheelEvent({ deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, timestamp: 250 }, "auto", pan.nextState);
    expect(latch.action).toBe("pan");

    const wheel = classifyWheelEvent({ deltaX: 0, deltaY: 3, deltaMode: 1, ctrlKey: false, metaKey: false, shiftKey: false, timestamp: 900 }, "auto", latch.nextState);
    expect(wheel.action).toBe("zoom");
    expect(wheel.zoomFactor).toBeLessThan(0.9);
  });
});
