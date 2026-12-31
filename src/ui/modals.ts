import { createLifecycleScope, type LifecycleScope } from "../core/lifecycle-scope";
import { App, FuzzySuggestModal, Modal, Setting, TFile } from "obsidian";
import { Scene, moveScene, removeScene, updateScene } from "../core/scenes";
import { t } from "../i18n";
import { iconButton } from "./dom";

export const MEDIA_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif", "pdf", "mp3", "wav", "m4a", "ogg", "mp4", "webm", "mov"]);

export class FilePickModal extends FuzzySuggestModal<TFile> {
  constructor(app: App, private readonly files: TFile[], placeholder: string, private readonly onPick: (f: TFile) => void) {
    super(app);
    this.setPlaceholder(placeholder);
  }
  getItems(): TFile[] {
    return this.files;
  }
  getItemText(f: TFile): string {
    return f.path;
  }
  onChooseItem(f: TFile): void {
    this.onPick(f);
  }
}

export class TextPromptModal extends Modal {
  private value: string;
  private readonly lifetime = createLifecycleScope();
  constructor(app: App, private readonly title: string, initial: string, private readonly placeholder: string, private readonly onSubmit: (v: string) => void,
    private readonly ownerScope?: LifecycleScope) {
    super(app);
    this.value = initial;
  }
  onOpen(): void {
    this.titleEl.setText(this.title);
    const input = this.contentEl.createEl("input", { type: "text", cls: "cp-prompt-input", attr: { placeholder: this.placeholder } });
    input.value = this.value;
    input.addEventListener("input", () => (this.value = input.value));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.submit();
    });
    new Setting(this.contentEl).addButton((b) => b.setButtonText(t("ok")).setCta().onClick(() => this.submit()));
    const timer = window.setTimeout(() => { if (this.lifetime.isAlive()) input.focus(); }, 50);
    this.lifetime.onDispose(() => window.clearTimeout(timer));
    if (this.ownerScope) this.lifetime.onDispose(this.ownerScope.onDispose(() => this.close()));
  }
  private submit(): void {
    if (!this.lifetime.isAlive()) return;
    const v = this.value.trim();
    this.close();
    this.onSubmit(v);
  }
  onClose(): void {
    this.lifetime.dispose();
    this.contentEl.empty();
  }
}

export interface SceneListHost {
  scenes(): Scene[];
  save(list: Scene[]): void;
  go(scene: Scene): void;
  updateToCurrent(scene: Scene): void;
}

/** Scene manager: tap a row to jump; row buttons rename, reorder, refresh and delete. */
export class SceneListModal extends Modal {
  private renamePrompt: TextPromptModal | null = null;
  constructor(app: App, private readonly host: SceneListHost) {
    super(app);
  }
  onOpen(): void {
    this.titleEl.setText(t("scenes"));
    this.modalEl.addClass("cp-scene-modal");
    this.render();
  }
  private render(): void {
    const el = this.contentEl;
    el.empty();
    const list = this.host.scenes();
    const ul = el.createDiv({ cls: "cp-scene-list" });
    list.forEach((s, i) => {
      const row = ul.createDiv({ cls: "cp-scene-row" });
      const name = row.createDiv({ cls: "cp-scene-name", text: s.name });
      name.addEventListener("click", () => {
        this.close();
        this.host.go(s);
      });
      const actions = row.createDiv({ cls: "cp-scene-actions" });
      iconButton(actions, {
        icon: "pencil", label: t("rename"),
        onClick: () => {
          this.renamePrompt = new TextPromptModal(this.app, t("rename"), s.name, "", (v) => {
            this.host.save(updateScene(this.host.scenes(), s.id, { name: v }));
            this.render();
          });
          this.renamePrompt.open();
        },
      });
      iconButton(actions, { icon: "scan", label: t("update"), onClick: () => (this.host.updateToCurrent(s), this.render()) });
      const up = iconButton(actions, { icon: "chevron-up", label: t("moveUp"), onClick: () => (this.host.save(moveScene(this.host.scenes(), s.id, -1)), this.render()) });
      up.disabled = i === 0;
      const down = iconButton(actions, { icon: "chevron-down", label: t("moveDown"), onClick: () => (this.host.save(moveScene(this.host.scenes(), s.id, 1)), this.render()) });
      down.disabled = i === list.length - 1;
      iconButton(actions, { icon: "trash-2", label: t("delete"), cls: "mod-warning", onClick: () => (this.host.save(removeScene(this.host.scenes(), s.id)), this.render()) });
    });
  }
  onClose(): void {
    this.renamePrompt?.close();
    this.renamePrompt = null;
    this.contentEl.empty();
  }
}

