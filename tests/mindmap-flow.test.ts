import { expect, it } from "vitest";
import { findCutEdgeIds, polylineIntersectsPolyline, segmentsIntersect } from "@spatial-atlas/engine";
import {
  collectDirectedSubtreeIds, extractNoteTitleAndBody, layoutOutlineForest, parseMarkdownOutline, serializeOutlineMarkdown,
} from "../src/core/mindmap-flow";

const edges = ["ab", "bc", "ca", "ad"].map(([from, to]) => ({ from, to }));
const p = (x: number, y: number) => ({ x, y });

it("traverses breadth-first through excluded nodes without re-emitting roots", () => {
  expect([...collectDirectedSubtreeIds(["a"], edges)]).toEqual(["b", "d", "c"]);
  expect([...collectDirectedSubtreeIds(["a", "b"].values(), edges, { includeRoots: true, excludeIds: new Set(["b"]) })]).toEqual(["a", "d", "c"]);
});

it("skips frontmatter and prose, preserving mixed list nesting across dedents", () => {
  const input = "---\r\n- ignored\r\n---\r\nintro\n1) [X] A\n\t* [ ] B\n    2. C\n  + [x] D\n- E";
  expect(parseMarkdownOutline(input)).toEqual([{ text: "A", children: [
    { text: "B", children: [{ text: "C", children: [] }] }, { text: "D", children: [] }] }, { text: "E", children: [] }]);
  expect(parseMarkdownOutline("ordinary\ntext")).toEqual([]);
});

it("reserves leaf rows and anchors the first root by its center", () => {
  const { nodes, edges } = layoutOutlineForest(parseMarkdownOutline("- A\n  - B\n  - C\n- D"), p(5.2, 10),
    { width: 40, height: 20, gapX: 10, gapY: 4 });
  expect(nodes.map(n => [n.x, n.y, n.depth, n.parentTempId])).toEqual([[5, 0, 0, null], [55, -12, 1, "o-1"], [55, 12, 1, "o-1"], [5, 36, 0, null]]);
  expect(edges).toEqual(["o-2", "o-3"].map(toTempId => ({ fromTempId: "o-1", toTempId })));
});

it("exports sorted roots then disconnected cycles once, ignoring external edges", () => {
  const nodes = ["d", "c", "b", "a", "z"].map(id => ({ id, label: id, isMarkdownNote: id === "b", y: id === "b" ? -1 : 0 }));
  expect(serializeOutlineMarkdown(nodes, [...edges, { from: "external", to: "z" }])).toBe("- z\n- [[b]]\n  - c\n    - a\n      - d");
  expect(serializeOutlineMarkdown(nodes, [edges[3], edges[0]], { indent: "\t", wikilinkNotes: false })).toBe("- a\n\t- b\n\t- d\n- c\n- z");
});

it("cuts crossed paths once, including endpoint, collinear and point contacts", () => {
  const a = p(0, 0), b = p(4, 0);
  for (const [c, d] of [[b, b], [p(1, 0), p(8, 0)], [p(2, -1), p(2, 1)], [b, p(4, 3)]]) {
    expect(segmentsIntersect(a, b, c, d)).toBe(true);
  }
  expect(segmentsIntersect(a, a, b, b)).toBe(false);
  expect(segmentsIntersect(a, b, p(5, 0), p(7, 0))).toBe(false);
  expect(polylineIntersectsPolyline([a], [a, b])).toBe(false);
  const edge = { id: "hit", points: [a, b] };
  expect(findCutEdgeIds([p(-1, 1), p(1, 1), p(1, -1)], [edge, { id: "miss", points: [a, a] }, edge])).toEqual(["hit"]);
});

it("sanitizes the first line only and preserves paragraph breaks in the body", () => {
  expect(extractNoteTitleAndBody(" ## A/B:C?\r\n\r\n body\r\n\r\n- item ")).toEqual({ title: "A-B-C-", body: " ## A/B:C?\n\n body\n\n- item " });
  const long = "a".repeat(70);
  expect(extractNoteTitleAndBody(long + "\nMore")).toEqual({ title: long.slice(0, 60), body: long + "\nMore" });
  expect(extractNoteTitleAndBody("Plain\nMore")).toEqual({ title: "Plain", body: "More" });
  expect(extractNoteTitleAndBody("\n body", "Fallback")).toEqual({ title: "Fallback", body: " body" });
  expect(extractNoteTitleAndBody("").title).toBe("Note");
});

it.each(["    code()", "\t- nested", "  \t  mixed"])("retains the indentation of %j after blank lines", line => {
  expect(extractNoteTitleAndBody("Title\r\n \t\r\n\r\n" + line + "\nnext  \n").body).toBe(line + "\nnext");
});
