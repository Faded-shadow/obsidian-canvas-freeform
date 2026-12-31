import { App, arrayBufferToBase64, Notice, TFile } from "obsidian";
import { uniqueVaultPath } from "../canvas-api";
import type { Canvas } from "../canvas-types";
import { canvasToSvg } from "../core/export-svg";
import { jpegToPdf } from "../core/pdf";
import { t } from "../i18n";

const IMAGE_EXT: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp", avif: "image/avif",
};

async function imageMap(app: App, canvas: Canvas, only?: Set<string>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const n of canvas.getData().nodes) {
    if (n.type !== "file" || (only && !only.has(n.id))) continue;
    const file = app.vault.getAbstractFileByPath(n.file);
    if (!(file instanceof TFile)) continue;
    const mime = IMAGE_EXT[file.extension.toLowerCase()];
    if (!mime) continue;
    const buf = await app.vault.readBinary(file);
    out.set(n.id, `data:${mime};base64,${arrayBufferToBase64(buf)}`);
  }
  return out;
}

async function buildSvg(app: App, canvas: Canvas, only?: Set<string>): Promise<string | null> {
  const images = await imageMap(app, canvas, only);
  return canvasToSvg(canvas.getData(), { images, only });
}

async function rasterize(svg: string, type: "image/png" | "image/jpeg", maxSide = 8192): Promise<{ data: ArrayBuffer; width: number; height: number }> {
  const w = Number(/width="(\d+)"/.exec(svg)?.[1] ?? 1000);
  const h = Number(/height="(\d+)"/.exec(svg)?.[1] ?? 1000);
  const scale = Math.min(2, maxSide / Math.max(w, h));
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error("svg render failed"));
      img.src = url;
    });
    const cnv = document.createElement("canvas");
    cnv.width = Math.max(1, Math.round(w * scale));
    cnv.height = Math.max(1, Math.round(h * scale));
    const ctx = cnv.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, cnv.width, cnv.height);
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob>((res, rej) => cnv.toBlob((b) => (b ? res(b) : rej(new Error("encode failed"))), type, 0.92));
    return { data: await blob.arrayBuffer(), width: cnv.width, height: cnv.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Exports the whole canvas (or the selected nodes) next to the canvas file. */
export async function exportCanvas(app: App, canvas: Canvas, format: "svg" | "png" | "pdf", only?: Set<string>): Promise<TFile | null> {
  try {
    const svg = await buildSvg(app, canvas, only);
    if (!svg) {
      new Notice(t("emptyCanvas"));
      return null;
    }
    const src = canvas.view.file;
    const base = src ? src.path.replace(/\.canvas$/, "") : "Canvas";
    const path = await uniqueVaultPath(app, base, format);
    let file: TFile;
    if (format === "svg") file = await app.vault.create(path, svg);
    else if (format === "png") file = await app.vault.createBinary(path, (await rasterize(svg, "image/png")).data);
    else {
      const jpg = await rasterize(svg, "image/jpeg", 6000);
      const pdf = jpegToPdf(new Uint8Array(jpg.data), jpg.width, jpg.height);
      file = await app.vault.createBinary(path, pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer);
    }
    new Notice(`${t("exported")}: ${file.path}`);
    return file;
  } catch (err) {
    console.error("Canvas Freeform: export failed", err);
    new Notice(t("exportFailed"));
    return null;
  }
}

