import type { CanvasView } from "../canvas-types";
import { t } from "../i18n";
import type { CanvasFreeformHost } from "../plugin-contract";
import { iconButton } from "./dom";

/** Top-left floating icon pill to jump back to Spatial Atlas without repeating Obsidian's header title. */
export class AtlasBreadcrumb {
  private readonly homeBtn: HTMLButtonElement;

  constructor(root: HTMLElement, private readonly plugin: CanvasFreeformHost, private readonly view: CanvasView) {
    this.homeBtn = iconButton(root, {
      icon: "map",
      label: t("atlasHome"),
      cls: "cp-breadcrumb-home",
      onClick: () => {
        if (this.view.file) void this.plugin.revealInSpatialAtlas(this.view.file.path);
      },
    });
  }

  sync(searchOpen: boolean): void {
    const show = !searchOpen && !!this.view.file && this.plugin.hasSpatialAtlas();
    this.homeBtn.toggleClass("is-visible", show);
  }

  destroy(): void {
    this.homeBtn.remove();
  }
}
