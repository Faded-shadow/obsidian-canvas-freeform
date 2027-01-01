import type { TrackpadFeelPreset, WheelNavigationMode } from "@spatial-atlas/engine";
import { normalizeTrackpadFeelPreset } from "@spatial-atlas/engine";
import { sanitizeScenes, type Scene } from "./scenes";
import {
  DEFAULT_SUMMARY_SETTINGS,
  SUMMARY_FALLBACK_MODES,
  SUMMARY_FIELD_PRESETS,
  SUMMARY_SOURCE_MODES,
  type SummaryFallbackMode,
  type SummaryFieldPreset,
  type SummarySettings,
  type SummarySourceMode,
} from "./summary-source";

export interface Settings extends SummarySettings {
  fingerDraw: boolean;
  showGrid: boolean;
  drawingFolder: string;
  mouseGestures: boolean;
  doubleClickBoxSelect: boolean;
  middleClickPan: boolean;
  rightClickPan: boolean;
  wheelMode: WheelNavigationMode;
  trackpadAutoSelect: boolean;
  trackpadPanGain: number;
  trackpadFeelPreset: TrackpadFeelPreset;
  summaryCardMode: boolean;
  showExternalLinksBadge: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  fingerDraw: true,
  showGrid: true,
  drawingFolder: "",
  mouseGestures: false,
  doubleClickBoxSelect: true,
  middleClickPan: true,
  rightClickPan: true,
  wheelMode: "auto",
  trackpadAutoSelect: true,
  trackpadPanGain: 0.85,
  trackpadFeelPreset: "pg-linear-calm",
  summaryCardMode: true,
  ...DEFAULT_SUMMARY_SETTINGS,
  showExternalLinksBadge: true,
};

function sanitizeSettings(input: unknown): Settings {
  const settings = { ...DEFAULT_SETTINGS };
  if (!input || typeof input !== "object") return settings;
  for (const key of Object.keys(settings) as (keyof Settings)[]) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value !== typeof settings[key]) continue;
    if (typeof value === "number" && !Number.isFinite(value)) continue;
    if (key === "wheelMode" && !["auto", "trackpad", "mouse"].includes(String(value))) continue;
    if (key === "summarySource" && !SUMMARY_SOURCE_MODES.includes(value as SummarySourceMode)) continue;
    if (key === "summaryFieldPreset" && !SUMMARY_FIELD_PRESETS.includes(value as SummaryFieldPreset)) continue;
    if (key === "summaryFallback" && !SUMMARY_FALLBACK_MODES.includes(value as SummaryFallbackMode)) continue;
    Object.assign(settings, { [key]: value });
  }
  settings.trackpadPanGain = Math.max(0.45, Math.min(1.4, settings.trackpadPanGain));
  settings.trackpadFeelPreset = normalizeTrackpadFeelPreset(settings.trackpadFeelPreset);
  return settings;
}

type Scenes = Record<string, Scene[]>;

export function normalizePluginState(raw: unknown): { settings: Settings; scenes: Scenes } {
  const data = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return { settings: sanitizeSettings(data.settings), scenes: sanitizeScenes(data.scenes) };
}

export function deleteScenePath(scenes: Scenes, path: string): Scenes {
  if (!Object.prototype.hasOwnProperty.call(scenes, path)) return scenes;
  const next = Object.assign(Object.create(null) as Scenes, scenes);
  delete next[path];
  return next;
}

export function renameScenePath(scenes: Scenes, oldPath: string, newPath: string): Scenes {
  if (oldPath === newPath) return scenes;
  const next = deleteScenePath(scenes, oldPath);
  if (next !== scenes) next[newPath] = scenes[oldPath];
  return next;
}
