import { resolveCanvasColor } from "@spatial-atlas/engine";
import { escapeXml } from "./drawing";
import { buildEdgePath, EdgePathStyle } from "./edge-path";
import { IdRect, Point, Side, sideAnchor, sideNormal, toBBox, unionBBox } from "./geometry";
import { ShapeKind, shapeSvgElement } from "./shapes";

// The exporter consumes JSON Canvas data, not Obsidian's live canvas objects.
type ExportNode = IdRect & { [key: string]: unknown; color?: string; cpSticky?: boolean; cpShape?: ShapeKind } & (
  | { type: "group"; label?: string } | { type: "text"; text: string }
  | { type: "file"; file: string } | { type: "link"; url: string }
);

interface ExportEdge {
  [key: string]: unknown;
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: Side;
  toSide?: Side;
  fromEnd?: "arrow" | "none";
  toEnd?: "arrow" | "none";
  cpPath?: EdgePathStyle;
  color?: string;
  label?: string;
}

interface CanvasData {
  [key: string]: unknown;
  nodes: ExportNode[];
  edges: ExportEdge[];
}

interface ExportOptions {
  /** Data URIs for file nodes that should be rendered as images, keyed by node id. */
  images?: Map<string, string>;
  /** Only export these node ids (and edges between them). */
  only?: Set<string>;
  padding?: number;
  background?: string;
}

const FONT = 16;
const LINE = 24;

/** Approximate rendered width of a string; CJK glyphs count double. */
function textWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += /[\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(ch) ? FONT : FONT * 0.55;
  return w;
}

/** Greedy line wrapping that also breaks long words and CJK runs. */
export function wrapText(text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const token of para.split(/(\s+|[\u2e80-\u9fff])/).filter((t) => t !== "")) {
      if (textWidth(line + token) <= maxWidth || line === "") {
        line += token;
        while (textWidth(line) > maxWidth && line.length > 1) {
          let cut = line.length - 1;
          while (cut > 1 && textWidth(line.slice(0, cut)) > maxWidth) cut--;
          out.push(line.slice(0, cut));
          line = line.slice(cut);
        }
      } else {
        out.push(line.trimEnd());
        line = token.trimStart();
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

/** Strips the most common markdown syntax for a plain-text rendering. */
export const plainText = (md: string): string =>
  md
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~|`)/g, "")
    .replace(/!?\[\[([^\]|]+)(\|([^\]]+))?\]\]/g, (_, a: string, __: string, b?: string) => b ?? a)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .trim();

function curvePath(a: Point, sa: Side, b: Point, sb: Side): string {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const k = Math.min(150, Math.max(40, dist / 2));
  const na = sideNormal(sa);
  const nb = sideNormal(sb);
  return `M${a.x} ${a.y} C${a.x + na.x * k} ${a.y + na.y * k} ${b.x + nb.x * k} ${b.y + nb.y * k} ${b.x} ${b.y}`;
}

function edgeSvg(e: ExportEdge, nodes: Map<string, ExportNode>): string {
  const from = nodes.get(e.fromNode);
  const to = nodes.get(e.toNode);
  if (!from || !to) return "";
  const fs = e.fromSide ?? "right";
  const ts = e.toSide ?? "left";
  const a = sideAnchor(toBBox(from), fs);
  const b = sideAnchor(toBBox(to), ts);
  const color = resolveCanvasColor(e.color, "#8a8a8a");
  const style = e.cpPath ?? "curve";
  const toArrow = (e.toEnd ?? "arrow") === "arrow";
  const fromArrow = e.fromEnd === "arrow";
  const d = style === "curve" ? curvePath(a, fs, b, ts) : buildEdgePath(style, a, fs, b, ts, false, false, [toBBox(from), toBBox(to)]).d;
  const markers = `${toArrow ? ' marker-end="url(#cp-arrow)"' : ""}${fromArrow ? ' marker-start="url(#cp-arrow-start)"' : ""}`;
  let label = "";
  if (e.label) {
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    label = `<text x="${m.x}" y="${m.y}" text-anchor="middle" dominant-baseline="middle" font-size="14" fill="#444" stroke="#fff" stroke-width="4" paint-order="stroke">${escapeXml(e.label)}</text>`;
  }
  return `<path d="${d}" fill="none" stroke="${color}" stroke-width="3" color="${color}"${markers}/>${label}`;
}

function textBlock(text: string, x: number, y: number, width: number, height: number, centered: boolean): string {
  const lines = wrapText(plainText(text), width - 32);
  const maxLines = Math.max(1, Math.floor((height - 16) / LINE));
  const shown = lines.slice(0, maxLines);
  const top = centered ? y + height / 2 - (shown.length * LINE) / 2 + LINE * 0.75 : y + 16 + LINE * 0.75;
  const tx = centered ? x + width / 2 : x + 16;
  const anchor = centered ? ' text-anchor="middle"' : "";
  return shown
    .map((l, i) => `<text x="${tx}" y="${top + i * LINE}" font-size="${FONT}"${anchor} fill="#222">${escapeXml(l)}</text>`)
    .join("");
}

function nodeSvg(n: ExportNode, opts: ExportOptions): string {
  const { x, y, width: w, height: h } = n;
  const color = resolveCanvasColor(n.color, "#9a9a9a");
  const shape = n.cpShape;
  const sticky = n.cpSticky === true;
  if (n.type === "group") {
    const label = n.label ? `<text x="${x}" y="${y - 8}" font-size="15" fill="${color}">${escapeXml(n.label)}</text>` : "";
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${color}" fill-opacity="0.06" stroke="${color}" stroke-width="2"/>${label}`;
  }
  const image = opts.images?.get(n.id);
  if (image) return `<image href="${image}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet"/>`;
  let body: string;
  if (shape && shape !== "rect") body = shapeSvgElement(shape, x, y, w, h, color);
  else if (sticky)
    body = `<rect x="${x + 2}" y="${y + 4}" width="${w}" height="${h}" fill="#000" fill-opacity="0.08"/><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${color}" fill-opacity="0.45"/>`;
  else
    body = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${shape === "rect" ? 2 : 10}" fill="#fff" stroke="${color}" stroke-width="2"/>`;
  let text = "";
  if (n.type === "text") text = textBlock(n.text, x, y, w, h, !!shape || sticky);
  if (n.type === "file") text = textBlock(n.file.split("/").pop() ?? n.file, x, y, w, h, false);
  if (n.type === "link") text = textBlock(n.url, x, y, w, h, false);
  return body + text;
}

/** Renders canvas data to a standalone SVG document. */
export function canvasToSvg(data: CanvasData, opts: ExportOptions = {}): string | null {
  const nodes = data.nodes.filter((n) => !opts.only || opts.only.has(n.id));
  const bounds = unionBBox(nodes.map(toBBox));
  if (!bounds) return null;
  const pad = opts.padding ?? 40;
  const minX = bounds.minX - pad;
  const minY = bounds.minY - pad - 24;
  const w = bounds.maxX - bounds.minX + pad * 2;
  const h = bounds.maxY - bounds.minY + pad * 2 + 24;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const groups = nodes.filter((n) => n.type === "group");
  const others = nodes.filter((n) => n.type !== "group");
  const edges = data.edges.filter((e) => byId.has(e.fromNode) && byId.has(e.toNode));
  const defs =
    `<defs>` +
    `<marker id="cp-arrow" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0 L12 6 L0 12 z" fill="context-stroke"/></marker>` +
    `<marker id="cp-arrow-start" viewBox="0 0 12 12" refX="1" refY="6" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0 0 L12 6 L0 12 z" fill="context-stroke"/></marker>` +
    `</defs>`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(w)}" height="${Math.ceil(h)}" viewBox="${minX} ${minY} ${w} ${h}" font-family="-apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif">` +
    defs +
    `<rect x="${minX}" y="${minY}" width="${w}" height="${h}" fill="${opts.background ?? "#ffffff"}"/>` +
    groups.map((n) => nodeSvg(n, opts)).join("") +
    edges.map((e) => edgeSvg(e, byId)).join("") +
    others.map((n) => nodeSvg(n, opts)).join("") +
    `</svg>`
  );
}

