import { animateView } from "../canvas-api";
import type { CanvasView } from "../canvas-types";
import { addScene, nextSceneName, Scene, sceneZoom, stepIndex, updateScene } from "../core/scenes";
import { t } from "../i18n";
import type { CanvasFreeformHost } from "../plugin-contract";
import { divider, icon, iconButton } from "./dom";
import { SceneListModal } from "./modals";

export class SceneBar {
  private readonly sceneBar: HTMLElement;
  private readonly sceneName: HTMLButtonElement;
  private list: SceneListModal | null = null;
  private sceneIndex = -1;
  private showScenes = false;

  constructor(root: HTMLElement, private readonly plugin: Pick<CanvasFreeformHost, "app" | "getScenes" | "setScenes">, private readonly view: CanvasView) {
    const bar = (this.sceneBar = root.createDiv({ cls: "cp-toolbar cp-scenebar" }));
    iconButton(bar, { icon: "chevron-left", label: t("prevScene"), onClick: () => this.stepScene(-1) });
    this.sceneName = bar.createEl("button", { cls: "cp-scene-current" });
    this.sceneName.setAttr("aria-label", t("sceneList"));
    this.sceneName.onclick = () => this.openSceneList();
    iconButton(bar, { icon: "chevron-right", label: t("nextScene"), onClick: () => this.stepScene(1) });
    divider(bar);
    iconButton(bar, { icon: "plus", label: t("addScene"), onClick: () => this.addScene() });
  }

  private scenePath(): string {
    return this.view.file?.path ?? "";
  }

  scenes(): Scene[] {
    return this.plugin.getScenes(this.scenePath());
  }

  private saveScenes(list: Scene[]): void {
    this.plugin.setScenes(this.scenePath(), list);
    if (this.sceneIndex >= list.length) this.sceneIndex = list.length - 1;
  }

  private currentViewport() {
    const c = this.view.canvas;
    const r = c.wrapperEl.getBoundingClientRect();
    return { x: c.x, y: c.y, zoom: c.zoom, width: r.width / c.scale, height: r.height / c.scale };
  }

  addScene(): void {
    const list = this.scenes();
    const next = addScene(list, this.currentViewport(), nextSceneName(list, t("scene")));
    this.saveScenes(next);
    this.sceneIndex = next.length - 1;
    this.showScenes = true;
  }

  goScene(scene: Scene): void {
    const r = this.view.canvas.wrapperEl.getBoundingClientRect();
    this.sceneIndex = this.scenes().findIndex((s) => s.id === scene.id);
    animateView(this.view.canvas, scene.x, scene.y, sceneZoom(scene, r.width, r.height));
  }

  stepScene(dir: 1 | -1): void {
    const list = this.scenes();
    const i = stepIndex(list.length, this.sceneIndex, dir);
    if (i >= 0) this.goScene(list[i]);
  }

  openSceneList(): void {
    this.list?.close();
    this.list = new SceneListModal(this.plugin.app, {
      scenes: () => this.scenes(),
      save: (l) => this.saveScenes(l),
      go: (s) => this.goScene(s),
      updateToCurrent: (s) => this.saveScenes(updateScene(this.scenes(), s.id, this.currentViewport())),
    });
    this.list.open();
  }

  get isVisible(): boolean { return this.showScenes; }

  toggle(force = !this.showScenes): void {
    this.showScenes = force;
  }

  syncLabel(): void {
    this.sceneBar.toggleClass("is-visible", this.showScenes);
    if (this.showScenes) {
      const cur = this.scenes()[this.sceneIndex];
      const label = cur ? cur.name : "";
      if (this.sceneName.dataset.label !== label || (!label && !this.sceneName.firstChild)) {
        this.sceneName.dataset.label = label;
        if (label) this.sceneName.setText(label);
        else icon(this.sceneName, "list");
      }
    }
  }

  destroy(): void {
    this.list?.close();
    this.list = null;
    this.sceneName.onclick = null;
    this.sceneBar.empty();
    this.sceneBar.remove();
  }
}
