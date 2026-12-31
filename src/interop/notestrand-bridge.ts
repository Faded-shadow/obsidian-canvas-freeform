import type { App } from "obsidian";
import type { NotestrandQuickCaptureOptions } from "../plugin-contract";

const NOTESTRAND_PLUGIN_ID = "notestrand";

interface NotestrandPluginApi {
  openQuickCapture?(options?: NotestrandQuickCaptureOptions): void;
}

function notestrandPlugin(app: App): NotestrandPluginApi | undefined {
  const runtime = app as App & {
    plugins?: { getPlugin?(id: typeof NOTESTRAND_PLUGIN_ID): NotestrandPluginApi | undefined };
  };
  return runtime.plugins?.getPlugin?.(NOTESTRAND_PLUGIN_ID);
}

export function hasNotestrand(app: App): boolean {
  return !!notestrandPlugin(app);
}

export function openNotestrandCapture(app: App, options?: NotestrandQuickCaptureOptions): boolean {
  const plugin = notestrandPlugin(app);
  if (typeof plugin?.openQuickCapture === "function") {
    plugin.openQuickCapture(options);
    return true;
  }
  return false;
}
