import { Canvas, CanvasEdge, isGroup } from "./canvas-types";
import { buildEdgePath, EdgePathStyle } from "./core/edge-path";
import { sideAnchor } from "./core/geometry";
import { ShapeKind, SHAPES, shapeElementSpec } from "./core/shapes";

export type EdgeProto = { updatePath(this: CanvasEdge): void };

/** Draws straight/elbow lines for edges that carry `cpPath`. Returns an uninstaller. */
export function patchEdgePrototype(proto: EdgeProto): () => void {
  const original = proto.updatePath;
  let active = true;
  function wrapped(this: CanvasEdge) {
    original.call(this);
    if (!active) return;
    try {
      applyEdgeStyle(this);
    } catch (e) {
      console.error("canvas-freeform: edge style", e);
    }
  }
  proto.updatePath = wrapped;
  return () => {
    active = false;
    if (proto.updatePath === wrapped) proto.updatePath = original;
  };
}

function applyEdgeStyle(edge: CanvasEdge): void {
  const style = edge.unknownData?.cpPath as EdgePathStyle | undefined;
  if (!style || style === "curve") return;
  const fb = edge.from.node.getBBox();
  const tb = edge.to.node.getBBox();
  const a = sideAnchor(fb, edge.from.side);
  const b = sideAnchor(tb, edge.to.side);
  const p = buildEdgePath(style, a, edge.from.side, b, edge.to.side, !!edge.fromLineEnd, !!edge.toLineEnd, [fb, tb]);
  edge.path.display.setAttribute("d", p.d);
  edge.path.interaction.setAttribute("d", p.d);
  if (edge.fromLineEnd) edge.fromLineEnd.el.style.transform = `translate(${a.x}px, ${a.y}px) rotate(${p.fromAngle}deg)`;
  if (edge.toLineEnd) edge.toLineEnd.el.style.transform = `translate(${b.x}px, ${b.y}px) rotate(${p.toAngle}deg)`;
  // Keep the label centred on the visible line.
  const mid = p.points[Math.floor((p.points.length - 1) / 2)];
  const next = p.points[Math.floor((p.points.length - 1) / 2) + 1] ?? mid;
  const c = { x: (mid.x + next.x) / 2, y: (mid.y + next.y) / 2 };
  edge.bezier = { from: a, to: b, cp1: c, cp2: c, path: p.d };
}

/**
 * Mirrors custom node fields (shape, sticky, lock) onto the DOM so CSS can style them.
 * Cheap to call repeatedly: only touches nodes whose state changed.
 */
export function syncDecorations(canvas: Canvas): void {
  for (const node of canvas.nodes.values()) {
    const el = node.nodeEl;
    const data = node.unknownData ?? {};
    const shape = SHAPES.includes(data.cpShape as ShapeKind) && !isGroup(node) ? (data.cpShape as ShapeKind) : "";
    if ((el.dataset.cpShape ?? "") !== shape) {
      el.querySelector(":scope > .cp-shape")?.remove();
      if (shape) {
        el.dataset.cpShape = shape;
        const svg = el.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("class", "cp-shape");
        svg.setAttribute("viewBox", "0 0 100 100");
        svg.setAttribute("preserveAspectRatio", "none");
        const spec = shapeElementSpec(shape);
        const child = el.ownerDocument.createElementNS("http://www.w3.org/2000/svg", spec.tag);
        for (const [k, v] of Object.entries(spec.attrs)) child.setAttribute(k, v);
        svg.appendChild(child);
        el.prepend(svg);
      } else delete el.dataset.cpShape;
    }
    el.toggleClass("cp-sticky", data.cpSticky === true);
    el.toggleClass("cp-locked", data.cpLocked === true);
  }
}

export function clearDecorations(canvas: Canvas): void {
  for (const { nodeEl } of canvas.nodes.values()) {
    nodeEl.querySelector(":scope > .cp-shape")?.remove();
    delete nodeEl.dataset.cpShape;
    nodeEl.removeClass("cp-sticky", "cp-locked");
  }
}
