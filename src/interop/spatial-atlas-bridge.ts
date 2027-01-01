import type { App, EventRef } from "obsidian";

const SPATIAL_ATLAS_PLUGIN_ID = "spatial-atlas";
const SPATIAL_ATLAS_REVEAL_EVENT = "spatial-atlas:reveal";
export const SPATIAL_ATLAS_PROVIDERS_CHANGED_EVENT = "spatial-atlas:providers-changed";
const CANVAS_FREEFORM_PROVIDER_ID = "canvas-freeform";

interface SpatialAtlasRevealPayload {
  path: string;
}

interface SpatialAtlasPluginApi {
  revealPath(path: string): Promise<boolean>;
  isProviderEnabled?(id: string): boolean;
}

// Obsidian's public App type omits the runtime plugin registry. Older Atlas
// versions may be present without implementing the direct API.
function spatialAtlas(app: App): Partial<SpatialAtlasPluginApi> | undefined {
  const runtime = app as App & {
    plugins?: { getPlugin?(id: typeof SPATIAL_ATLAS_PLUGIN_ID): Partial<SpatialAtlasPluginApi> | undefined };
  };
  return runtime.plugins?.getPlugin?.(SPATIAL_ATLAS_PLUGIN_ID);
}

function isAtlasAdapterEnabled(atlas: Partial<SpatialAtlasPluginApi> | undefined): boolean {
  if (!atlas) return false;
  return typeof atlas.isProviderEnabled === "function"
    ? atlas.isProviderEnabled(CANVAS_FREEFORM_PROVIDER_ID)
    : true;
}

export function hasSpatialAtlas(app: App): boolean {
  return isAtlasAdapterEnabled(spatialAtlas(app));
}

export async function revealInSpatialAtlas(app: App, path: string): Promise<boolean> {
  const atlas = spatialAtlas(app);
  if (atlas && !isAtlasAdapterEnabled(atlas)) return false;
  if (typeof atlas?.revealPath === "function") return atlas.revealPath(path);
  app.workspace.trigger(SPATIAL_ATLAS_REVEAL_EVENT, { path } satisfies SpatialAtlasRevealPayload);
  return false; // The event has no acknowledgement.
}

export function onSpatialAtlasProvidersChanged(app: App, callback: () => void): EventRef {
  const ws = app.workspace as unknown as {
    on(name: typeof SPATIAL_ATLAS_PROVIDERS_CHANGED_EVENT, cb: () => void): EventRef;
  };
  return ws.on(SPATIAL_ATLAS_PROVIDERS_CHANGED_EVENT, callback);
}
