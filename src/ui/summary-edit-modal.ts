import { createLifecycleScope } from "../core/lifecycle-scope";
import {
  cleanSummaryText,
  resolveFrontmatterSummary,
  resolveSummarySettings,
  type SummarySettings,
} from "../core/summary-source";
import { App, Modal, Notice, Setting, TFile } from "obsidian";
import { t } from "../i18n";

export function sanitizeSummaryText(raw: string): string {
  return cleanSummaryText(raw);
}

export async function saveNoteSummary(
  app: App,
  file: TFile,
  rawSummary: string,
  fieldKey = "summary",
  scope = createLifecycleScope(),
): Promise<string | null> {
  if (!scope.isAlive()) return null;
  const clean = sanitizeSummaryText(rawSummary);
  const key = fieldKey.trim() || "summary";
  try {
    await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      if (!clean) delete fm[key];
      else fm[key] = clean;
    });
    if (!scope.isAlive()) return null;
    const tpl = clean ? t("summaryUpdated") : t("summaryCleared");
    new Notice(tpl.replace("{name}", file.basename));
    return clean;
  } catch (err) {
    if (!scope.isAlive()) return null;
    console.error("Canvas Freeform: failed to update frontmatter summary", err);
    new Notice(t("summarySaveFailed"));
    return null;
  }
}

/** Modal for editing a Markdown file's bound frontmatter summary field from the Canvas node menu. */
export class SummaryEditModal extends Modal {
  private value: string;
  private readonly fieldKey: string;
  private readonly lifetime = createLifecycleScope();

  constructor(
    app: App,
    private readonly file: TFile,
    private readonly onSaved?: (nextSummary: string) => void,
    private readonly ownerScope = createLifecycleScope(),
    summarySettings?: Partial<SummarySettings>,
  ) {
    super(app);
    const fm = app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
    const resolved = resolveFrontmatterSummary(fm, resolveSummarySettings(summarySettings));
    this.value = resolved.editValue;
    this.fieldKey = resolved.writeKey;
  }

  onOpen(): void {
    this.titleEl.setText(`${t("editSummary")} — ${this.file.basename}`);
    const { contentEl } = this;
    contentEl.empty();

    const area = contentEl.createEl("textarea", {
      cls: "cp-summary-textarea",
      attr: { placeholder: t("summaryFieldPlaceholder").replace("{field}", this.fieldKey), rows: "3" },
    });
    area.value = this.value;
    area.addEventListener("input", () => { this.value = area.value; });
    area.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if ((e.ctrlKey || e.metaKey || !e.shiftKey) && e.key === "Enter") {
        e.preventDefault();
        void this.submit();
      }
    });

    new Setting(contentEl)
      .addButton((b) => b.setButtonText(t("cancel")).onClick(() => this.close()))
      .addButton((b) => b.setButtonText(t("save")).setCta().onClick(() => void this.submit()));

    const timer = window.setTimeout(() => {
      if (this.lifetime.isAlive()) { area.focus(); area.select(); }
    }, 15);
    this.lifetime.onDispose(() => window.clearTimeout(timer));
    this.lifetime.onDispose(this.ownerScope.onDispose(() => this.close()));
  }

  private async submit(): Promise<void> {
    const raw = this.value;
    this.close();
    const saved = await saveNoteSummary(this.app, this.file, raw, this.fieldKey, this.ownerScope);
    if (this.ownerScope.isAlive() && saved !== null) this.onSaved?.(saved);
  }

  onClose(): void {
    this.lifetime.dispose();
    this.contentEl.empty();
  }
}
