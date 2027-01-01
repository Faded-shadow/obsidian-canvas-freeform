import { App, Platform, Plugin, PluginSettingTab, requireApiVersion, Setting, type SettingDefinitionItem } from "obsidian";
import {
  ACTIVE_TRACKPAD_PRESETS,
  normalizeTrackpadFeelPreset,
  type WheelNavigationMode,
} from "@spatial-atlas/engine";
import type { SummaryFallbackMode, SummaryFieldPreset, SummarySourceMode } from "../core/summary-source";
import { t } from "../i18n";
import type { CanvasFreeformHost } from "../plugin-contract";
import { icon } from "./dom";
import {
  buildSettingDefinitions,
  FEEL_LABELS,
  STANDARD_SUMMARY_FIELDS,
  type SettingKey,
} from "./settings-definitions";

export class CanvasFreeformSettingTab extends PluginSettingTab {
  private readonly host: CanvasFreeformHost;
  private readonly openDisclosures = new Set<string>();

  constructor(app: App, plugin: CanvasFreeformHost & Plugin) {
    super(app, plugin);
    this.host = plugin;
  }

  hide(): void {
    super.hide();
    this.destroy();
  }

  destroy(): void {
    this.containerEl.empty();
  }

  getSettingDefinitions(): SettingDefinitionItem<SettingKey>[] {
    return buildSettingDefinitions(this.host.settings);
  }

  getControlValue(key: string): unknown {
    const s = this.host.settings;
    if (key === "trackpadFeelPreset") return normalizeTrackpadFeelPreset(s.trackpadFeelPreset);
    if (key === "summaryFallback" && s.summarySource === "heading" && s.summaryFallback === "heading") {
      return "first-paragraph";
    }
    if (key in s) return s[key as SettingKey];
    return undefined;
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    const s = this.host.settings;
    if (key === "trackpadFeelPreset") {
      s.trackpadFeelPreset = normalizeTrackpadFeelPreset(String(value));
    } else if (key === "summarySource") {
      s.summarySource = value as SummarySourceMode;
      if (s.summarySource === "heading" && s.summaryFallback === "heading") {
        s.summaryFallback = "first-paragraph";
      }
    } else if (key in s) {
      Object.assign(s, { [key]: value });
    }
    await this.host.saveSettings();

    if (key === "showGrid") this.host.forEachController((c) => c.applyGrid());
    if (key === "wheelMode" || key === "trackpadAutoSelect") this.host.forEachController((c) => c.syncToolClasses?.());
    if (key.startsWith("summary") || key === "showExternalLinksBadge") {
      this.host.forEachController((c) => c.refreshSummaryCards?.());
    }
    if (requireApiVersion("1.13.0")) {
      if (key === "summarySource") this.update();
      else if (["summaryCardMode", "summaryFieldPreset", "summaryFallback", "wheelMode", "trackpadFeelPreset"].includes(key)) {
        this.refreshDomState();
      }
    }
  }

  private createDisclosure(parent: HTMLElement, id: string, title: string): HTMLElement {
    const details = parent.createEl("details", { cls: "cp-settings-disclosure" });
    details.open = this.openDisclosures.has(id);
    const sum = details.createEl("summary", { cls: "cp-settings-disclosure-summary" });
    const chevron = sum.createSpan({ cls: "cp-settings-disclosure-chevron" });
    icon(chevron, "chevron-right");
    sum.createSpan({ text: title });
    details.addEventListener("toggle", () => {
      if (details.open) this.openDisclosures.add(id);
      else this.openDisclosures.delete(id);
    });
    return details.createDiv({ cls: "cp-settings-disclosure-body" });
  }

  /** Fallback imperative renderer for Obsidian versions earlier than 1.13.0. */
  display(): void {
    const el = this.containerEl;
    el.empty();
    const s = this.host.settings;
    const save = () => this.host.saveSettings();
    const refreshCards = () => this.host.forEachController((c) => c.refreshSummaryCards?.());

    new Setting(el).setName(t("settingsSectionCards")).setHeading();

    let summaryNested: HTMLElement;
    const renderSummaryOptions = () => {
      summaryNested.empty();
      summaryNested.toggleClass("is-hidden", !s.summaryCardMode);

      new Setting(summaryNested).setName(t("settingsSummarySource")).addDropdown((dd) =>
        dd
          .addOption("frontmatter", t("settingsSummarySourceFrontmatter"))
          .addOption("heading", t("settingsSummarySourceHeading"))
          .addOption("body", t("settingsSummarySourceBody"))
          .addOption("title-only", t("settingsSummarySourceTitleOnly"))
          .setValue(s.summarySource)
          .onChange(async (v) => {
            s.summarySource = v as SummarySourceMode;
            if (s.summarySource === "heading" && s.summaryFallback === "heading") s.summaryFallback = "first-paragraph";
            await save();
            refreshCards();
            renderSummaryOptions();
          }),
      );

      if (s.summarySource === "frontmatter") {
        let customFieldRow: Setting | null = null;
        new Setting(summaryNested).setName(t("settingsSummaryField")).addDropdown((dd) => {
          for (const field of STANDARD_SUMMARY_FIELDS) dd.addOption(field, field);
          dd.addOption("custom", t("settingsSummaryFieldCustom"));
          dd.setValue(s.summaryFieldPreset).onChange(async (v) => {
            s.summaryFieldPreset = v as SummaryFieldPreset;
            await save();
            refreshCards();
            customFieldRow?.settingEl.toggleClass("is-hidden", s.summaryFieldPreset !== "custom");
          });
        });

        customFieldRow = new Setting(summaryNested)
          .setName(t("settingsSummaryCustomFields"))
          .setDesc(t("settingsSummaryCustomFieldsDesc"))
          .addText((tx) =>
            tx.setPlaceholder("summary, description").setValue(s.summaryCustomFields).onChange((v) => {
              s.summaryCustomFields = v;
              void save().then(refreshCards);
            }),
          );
        customFieldRow.settingEl.toggleClass("is-hidden", s.summaryFieldPreset !== "custom");
      }

      if (s.summarySource === "heading") {
        new Setting(summaryNested)
          .setName(t("settingsSummaryHeadings"))
          .setDesc(t("settingsSummaryHeadingsDesc"))
          .addText((tx) =>
            tx.setPlaceholder("Summary, TL;DR").setValue(s.summaryHeadingNames).onChange((v) => {
              s.summaryHeadingNames = v;
              void save().then(refreshCards);
            }),
          );
      }

      if (s.summarySource === "frontmatter" || s.summarySource === "heading") {
        let fallbackHeadingRow: Setting | null = null;
        new Setting(summaryNested).setName(t("settingsSummaryFallback")).addDropdown((dd) => {
          dd.addOption("first-paragraph", t("settingsSummaryFallbackFirstPara"));
          if (s.summarySource === "frontmatter") dd.addOption("heading", t("settingsSummaryFallbackHeading"));
          dd.addOption("empty", t("settingsSummaryFallbackEmpty"));
          const current = s.summarySource === "heading" && s.summaryFallback === "heading" ? "first-paragraph" : s.summaryFallback;
          dd.setValue(current).onChange(async (v) => {
            s.summaryFallback = v as SummaryFallbackMode;
            await save();
            refreshCards();
            fallbackHeadingRow?.settingEl.toggleClass("is-hidden", s.summaryFallback !== "heading");
          });
        });

        if (s.summarySource === "frontmatter") {
          fallbackHeadingRow = new Setting(summaryNested)
            .setName(t("settingsSummaryHeadings"))
            .setDesc(t("settingsSummaryHeadingsDesc"))
            .addText((tx) =>
              tx.setPlaceholder("Summary, TL;DR").setValue(s.summaryHeadingNames).onChange((v) => {
                s.summaryHeadingNames = v;
                void save().then(refreshCards);
              }),
            );
          fallbackHeadingRow.settingEl.toggleClass("is-hidden", s.summaryFallback !== "heading");
        }
      }
    };

    new Setting(el)
      .setName(t("settingsSummaryCardMode"))
      .setDesc(t("settingsSummaryCardModeDesc"))
      .addToggle((tg) =>
        tg.setValue(s.summaryCardMode).onChange(async (v) => {
          s.summaryCardMode = v;
          await save();
          refreshCards();
          summaryNested.toggleClass("is-hidden", !v);
        }),
      );

    summaryNested = el.createDiv({ cls: "cp-settings-nested" });
    renderSummaryOptions();

    new Setting(el).setName(t("settingsExternalLinksBadge")).addToggle((tg) =>
      tg.setValue(s.showExternalLinksBadge).onChange(async (v) => {
        s.showExternalLinksBadge = v;
        await save();
        refreshCards();
      }),
    );

    new Setting(el).setName(t("settingsGrid")).addToggle((tg) =>
      tg.setValue(s.showGrid).onChange(async (v) => {
        s.showGrid = v;
        await save();
        this.host.forEachController((c) => c.applyGrid());
      }),
    );

    new Setting(el).setName(t("settingsSectionDrawing")).setHeading();
    const addFingerDraw = () =>
      new Setting(el).setName(t("settingsFingerDraw")).addToggle((tg) =>
        tg.setValue(s.fingerDraw).onChange((v) => ((s.fingerDraw = v), save())),
      );
    const addDrawingFolder = () =>
      new Setting(el).setName(t("settingsFolder")).setDesc(t("settingsFolderDesc"))
        .addText((tx) => tx.setValue(s.drawingFolder).onChange((v) => ((s.drawingFolder = v), save())));
    if (Platform.isMobile) { addFingerDraw(); addDrawingFolder(); } else { addDrawingFolder(); addFingerDraw(); }

    let pointerRoot: HTMLElement;
    if (Platform.isMobile) {
      pointerRoot = this.createDisclosure(el, "desktop-pointer", t("settingsDesktopPointer"));
    } else {
      new Setting(el).setName(t("settingsSectionPointer")).setHeading();
      pointerRoot = el;
    }

    let trackpadNested: HTMLElement;
    let panGainRow: Setting;
    const syncTrackpadVisibility = () => {
      trackpadNested.toggleClass("is-hidden", s.wheelMode === "mouse");
      panGainRow.settingEl.toggleClass("is-hidden", normalizeTrackpadFeelPreset(s.trackpadFeelPreset) !== "native");
    };

    new Setting(pointerRoot).setName(t("settingsWheelMode")).addDropdown((dd) =>
      dd
        .addOption("auto", t("settingsWheelAuto"))
        .addOption("trackpad", t("settingsWheelTrackpad"))
        .addOption("mouse", t("settingsWheelMouse"))
        .setValue(s.wheelMode)
        .onChange(async (v) => {
          s.wheelMode = v as WheelNavigationMode;
          await save();
          this.host.forEachController((c) => c.syncToolClasses?.());
          syncTrackpadVisibility();
        }),
    );

    trackpadNested = pointerRoot.createDiv({ cls: "cp-settings-nested" });
    new Setting(trackpadNested)
      .setName(t("settingsTrackpadAutoSelect"))
      .setDesc(t("settingsTrackpadAutoSelectDesc"))
      .addToggle((tg) =>
        tg.setValue(s.trackpadAutoSelect).onChange(async (v) => {
          s.trackpadAutoSelect = v;
          await save();
          this.host.forEachController((c) => c.syncToolClasses?.());
        }),
      );
    new Setting(trackpadNested).setName(t("settingsTrackpadFeel")).addDropdown((dd) => {
      for (const preset of ACTIVE_TRACKPAD_PRESETS) dd.addOption(preset, t(FEEL_LABELS[preset]));
      dd.setValue(normalizeTrackpadFeelPreset(s.trackpadFeelPreset)).onChange(async (value) => {
        s.trackpadFeelPreset = normalizeTrackpadFeelPreset(value);
        await save();
        syncTrackpadVisibility();
      });
    });
    panGainRow = new Setting(trackpadNested)
      .setName(t("settingsTrackpadPanGain"))
      .addSlider((sl) => sl.setLimits(0.45, 1.4, 0.05).setValue(s.trackpadPanGain).onChange((v) => ((s.trackpadPanGain = v), save())));
    syncTrackpadVisibility();

    const mouseBody = this.createDisclosure(pointerRoot, "mouse-gestures", t("settingsMouseGroup"));
    new Setting(mouseBody).setName(t("settingsDoubleClickBox")).addToggle((tg) => tg.setValue(s.doubleClickBoxSelect).onChange((v) => ((s.doubleClickBoxSelect = v), save())));
    new Setting(mouseBody).setName(t("settingsMiddleClickPan")).addToggle((tg) => tg.setValue(s.middleClickPan).onChange((v) => ((s.middleClickPan = v), save())));
    new Setting(mouseBody).setName(t("settingsRightClickPan")).addToggle((tg) => tg.setValue(s.rightClickPan).onChange((v) => ((s.rightClickPan = v), save())));
    new Setting(mouseBody).setName(t("settingsMouse")).setDesc(t("settingsMouseDesc")).addToggle((tg) => tg.setValue(s.mouseGestures).onChange((v) => ((s.mouseGestures = v), save())));
  }
}
