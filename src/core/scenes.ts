export interface Scene {
  id: string;
  name: string;
  x: number;
  y: number;
  zoom: number;
  /** Visible canvas area when saved, so the scene fits screens of other sizes. */
  width?: number;
  height?: number;
}

function isScene(value: unknown): value is Scene {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const scene = value as Partial<Scene>;
  return typeof scene.id === "string" && !!scene.id.trim() &&
    typeof scene.name === "string" && !!scene.name.trim() &&
    [scene.x, scene.y, scene.zoom].every(Number.isFinite) &&
    [scene.width, scene.height].every(n => n === undefined || (Number.isFinite(n) && n > 0));
}

export function sanitizeScenes(value: unknown): Record<string, Scene[]> {
  const scenes = Object.create(null) as Record<string, Scene[]>;
  if (!value || typeof value !== "object" || Array.isArray(value)) return scenes;
  for (const [path, list] of Object.entries(value)) {
    if (Array.isArray(list)) scenes[path] = list.filter(isScene);
  }
  return scenes;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
  width?: number;
  height?: number;
}

let counter = 0;
export const newId = (): string => `${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function addScene(list: Scene[], view: Viewport, name: string): Scene[] {
  return [...list, { id: newId(), name, ...view }];
}

export function updateScene(list: Scene[], id: string, patch: Partial<Omit<Scene, "id">>): Scene[] {
  return list.map((s) => (s.id === id ? { ...s, ...patch } : s));
}

export const removeScene = (list: Scene[], id: string): Scene[] => list.filter((s) => s.id !== id);

export function moveScene(list: Scene[], id: string, delta: number): Scene[] {
  const i = list.findIndex((s) => s.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** Index of the scene to show next; wraps around. `current` -1 means no scene shown yet. */
export function stepIndex(length: number, current: number, dir: 1 | -1): number {
  if (length === 0) return -1;
  if (current < 0) return dir === 1 ? 0 : length - 1;
  return (current + dir + length) % length;
}

/** Zoom (log2 scale) that shows the scene's saved area in a viewport of the given pixel size. */
export function sceneZoom(scene: Scene, viewWidth: number, viewHeight: number): number {
  if (!scene.width || !scene.height || !viewWidth || !viewHeight) return scene.zoom;
  return Math.log2(Math.min(viewWidth / scene.width, viewHeight / scene.height));
}

/** Next default name such as "Scene 3" that is not taken. */
export function nextSceneName(list: Scene[], base: string): string {
  let n = list.length + 1;
  const names = new Set(list.map((s) => s.name));
  while (names.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}
