import type { App } from "obsidian";
import type { Settings } from "./core/state-model";
import type { RawCanvasPayload } from "./core/canvas-model";
import type { Scene } from "./core/scenes";

export interface NotestrandQuickCaptureOptions {
  referencePath?: string;
  initialText?: string;
  tags?: string[];
}

export interface CanvasViewportTarget {
  x: number;
  y: number;
  width?: number;
  height?: number;
  zoom?: number;
}

export interface CanvasFreeformPluginApi {
  getScenes(path: string): Scene[];
  openCanvasAtScene(canvasPath: string, sceneId: string): Promise<boolean>;
  openCanvasAtViewport(canvasPath: string, viewport: CanvasViewportTarget): Promise<boolean>;
  appendNodesToCanvas(canvasPath: string, payload: RawCanvasPayload, options?: { focus?: boolean }): Promise<boolean>;
  applyCanvasPatch(canvasPath: string, nextRawJson: string): Promise<boolean>;
  hasSpatialAtlas(): boolean;
  revealInSpatialAtlas(path: string): Promise<boolean>;
  hasNotestrand(): boolean;
  openNotestrandCapture(options?: NotestrandQuickCaptureOptions): boolean;
}

export interface CanvasFreeformHost<TCanvas = unknown> {
  readonly app: App;
  readonly settings: Settings;
  saveSettings(): Promise<void>;
  forEachController(fn: (controller: { applyGrid(): void; syncToolClasses?(): void; refreshSummaryCards?(filePath?: string): void }) => void): void;
  ensureEdgePatch(canvas: TCanvas): void;
  getScenes(path: string): Scene[];
  setScenes(path: string, scenes: Scene[]): void;
  hasSpatialAtlas(): boolean;
  revealInSpatialAtlas(path: string): Promise<boolean>;
  hasNotestrand(): boolean;
  openNotestrandCapture(options?: NotestrandQuickCaptureOptions): boolean;
}
