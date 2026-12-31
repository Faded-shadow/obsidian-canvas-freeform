export type ShapeKind = "rect" | "rounded" | "ellipse" | "diamond" | "triangle" | "hexagon" | "parallelogram" | "star";

export const SHAPES: ShapeKind[] = ["rect", "rounded", "ellipse", "diamond", "triangle", "hexagon", "parallelogram", "star"];

/** Lucide icon used for each shape in pickers. */
export const SHAPE_ICONS: Record<ShapeKind, string> = {
  rect: "square",
  rounded: "square-dashed",
  ellipse: "circle",
  diamond: "diamond",
  triangle: "triangle",
  hexagon: "hexagon",
  parallelogram: "rectangle-horizontal",
  star: "star",
};

/** Shape outline in a 0..100 box, as SVG polygon points (null for shapes drawn with other elements). */
function shapePoints(kind: ShapeKind): [number, number][] | null {
  switch (kind) {
    case "diamond":
      return [[50, 0], [100, 50], [50, 100], [0, 50]];
    case "triangle":
      return [[50, 0], [100, 100], [0, 100]];
    case "hexagon":
      return [[25, 0], [75, 0], [100, 50], [75, 100], [25, 100], [0, 50]];
    case "parallelogram":
      return [[20, 0], [100, 0], [80, 100], [0, 100]];
    case "star": {
      const pts: [number, number][] = [];
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const r = i % 2 === 0 ? 50 : 22;
        pts.push([Math.round((50 + r * Math.cos(a)) * 10) / 10, Math.round((52 + r * Math.sin(a)) * 10) / 10]);
      }
      return pts;
    }
    default:
      return null;
  }
}

export interface ShapeElementSpec {
  tag: "polygon" | "ellipse" | "rect";
  attrs: Record<string, string>;
}

/** Pure DOM specification in a 0..100 viewBox used to decorate a canvas node without innerHTML. */
export function shapeElementSpec(kind: ShapeKind): ShapeElementSpec {
  const base = { class: "cp-shape-outline", "vector-effect": "non-scaling-stroke" };
  const pts = shapePoints(kind);
  if (pts) return { tag: "polygon", attrs: { points: pts.map((p) => p.join(",")).join(" "), ...base } };
  if (kind === "ellipse") return { tag: "ellipse", attrs: { cx: "50", cy: "50", rx: "49", ry: "49", ...base } };
  return { tag: "rect", attrs: { x: "0.5", y: "0.5", width: "99", height: "99", rx: kind === "rounded" ? "12" : "0", ...base } };
}

/** Inner SVG markup in a 0..100 viewBox used to decorate a canvas node. */
export function shapeMarkup(kind: ShapeKind): string {
  const common = 'class="cp-shape-outline" vector-effect="non-scaling-stroke"';
  const pts = shapePoints(kind);
  if (pts) return `<polygon points="${pts.map((p) => p.join(",")).join(" ")}" ${common}/>`;
  if (kind === "ellipse") return `<ellipse cx="50" cy="50" rx="49" ry="49" ${common}/>`;
  return `<rect x="0.5" y="0.5" width="99" height="99" rx="${kind === "rounded" ? 12 : 0}" ${common}/>`;
}

/** Shape as an SVG element in canvas coordinates, used by export. */
export function shapeSvgElement(kind: ShapeKind, x: number, y: number, w: number, h: number, color: string): string {
  const style = `fill="${color}" fill-opacity="0.18" stroke="${color}" stroke-width="2"`;
  const pts = shapePoints(kind);
  if (pts) return `<polygon points="${pts.map(([px, py]) => `${x + (px / 100) * w},${y + (py / 100) * h}`).join(" ")}" ${style}/>`;
  if (kind === "ellipse") return `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" ${style}/>`;
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${kind === "rounded" ? 16 : 0}" ${style}/>`;
}
