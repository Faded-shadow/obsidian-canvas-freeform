import type { App } from "obsidian";

const SPATIAL_ATLAS_PLUGIN_ID = "spatial-atlas";
const SPATIAL_ATLAS_REVEAL_EVENT = "spatial-atlas:reveal";

interface SpatialAtlasRevealPayload {
  path: string;
}

interface SpatialAtlasPluginApi {
  revealPath(path: string): Promise<boolean>;
}

// Obsidian's public App type omits the runtime plugin registry. Older Atlas
// versions may be present without implementing the direct API.
function spatialAtlas(app: App): Partial<SpatialAtlasPluginApi> | undefined {
  const runtime = app as App & {
    plugins?: { getPlugin?(id: typeof SPATIAL_ATLAS_PLUGIN_ID): Partial<SpatialAtlasPluginApi> | undefined };
  };
  return runtime.plugins?.getPlugin?.(SPATIAL_ATLAS_PLUGIN_ID);
}

export function hasSpatialAtlas(app: App): boolean {
  return !!spatialAtlas(app);
}

export async function revealInSpatialAtlas(app: App, path: string): Promise<boolean> {
  const atlas = spatialAtlas(app);
  if (typeof atlas?.revealPath === "function") return atlas.revealPath(path);
  app.workspace.trigger(SPATIAL_ATLAS_REVEAL_EVENT, { path } satisfies SpatialAtlasRevealPayload);
  return false; // The event has no acknowledgement.
}
