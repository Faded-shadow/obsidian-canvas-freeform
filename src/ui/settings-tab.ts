import { App, Plugin, PluginSettingTab, Setting } from "obsidian";
import {
  ACTIVE_TRACKPAD_PRESETS,
  normalizeTrackpadFeelPreset,
  type ActiveTrackpadPreset,
  type WheelNavigationMode,
} from "@spatial-atlas/engine";
import { t, type I18nKey } from "../i18n";
import type { CanvasFreeformHost } from "../plugin-contract";

const FEEL_LABELS: Record<ActiveTrackpadPreset, I18nKey> = {
  "pg-linear-calm": "feel-pg-linear-calm",
  "pg-linear-mac": "feel-pg-linear-mac",
  "arch-damped": "feel-arch-damped",
  "pg-flight": "feel-pg-flight",
  native: "feel-native",
};

export class CanvasFreeformSettingTab extends PluginSettingTab {
  private readonly host: CanvasFreeformHost;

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

  display(): void {
    const el = this.containerEl;
    el.empty();
    const s = this.host.settings;
    const save = () => this.host.saveSettings();
    new Setting(el).setName(t("settingsFingerDraw")).addToggle((tg) => tg.setValue(s.fingerDraw).onChange((v) => ((s.fingerDraw = v), save())));
    new Setting(el).setName(t("settingsGrid")).addToggle((tg) =>
      tg.setValue(s.showGrid).onChange(async (v) => {
        s.showGrid = v;
        await save();
        this.host.forEachController((c) => c.applyGrid());
      }),
    );
    new Setting(el)
      .setName(t("settingsFolder"))
      .setDesc(t("settingsFolderDesc"))
      .addText((tx) => tx.setValue(s.drawingFolder).onChange((v) => ((s.drawingFolder = v), save())));
    new Setting(el)
      .setName(t("settingsMouse"))
      .addToggle((tg) => tg.setValue(s.mouseGestures).onChange((v) => ((s.mouseGestures = v), save())));
    new Setting(el)
      .setName(t("settingsDoubleClickBox"))
      .addToggle((tg) => tg.setValue(s.doubleClickBoxSelect).onChange((v) => ((s.doubleClickBoxSelect = v), save())));
    new Setting(el)
      .setName(t("settingsMiddleClickPan"))
      .addToggle((tg) => tg.setValue(s.middleClickPan).onChange((v) => ((s.middleClickPan = v), save())));
    new Setting(el)
      .setName(t("settingsRightClickPan"))
      .addToggle((tg) => tg.setValue(s.rightClickPan).onChange((v) => ((s.rightClickPan = v), save())));
    new Setting(el)
      .setName(t("settingsWheelMode"))
      .addDropdown((dd) =>
        dd
          .addOption("auto", t("settingsWheelAuto"))
          .addOption("trackpad", t("settingsWheelTrackpad"))
          .addOption("mouse", t("settingsWheelMouse"))
          .setValue(s.wheelMode)
          .onChange(async (v) => {
            s.wheelMode = v as WheelNavigationMode;
            await save();
            this.host.forEachController((c) => c.syncToolClasses?.());
          }),
      );
    new Setting(el)
      .setName(t("settingsTrackpadAutoSelect"))
      .setDesc(t("settingsTrackpadAutoSelectDesc"))
      .addToggle((tg) =>
        tg.setValue(s.trackpadAutoSelect).onChange(async (v) => {
          s.trackpadAutoSelect = v;
          await save();
          this.host.forEachController((c) => c.syncToolClasses?.());
        }),
      );
    new Setting(el).setName(t("settingsTrackpadFeel")).addDropdown((dd) => {
      for (const preset of ACTIVE_TRACKPAD_PRESETS) dd.addOption(preset, t(FEEL_LABELS[preset]));
      dd.setValue(normalizeTrackpadFeelPreset(s.trackpadFeelPreset)).onChange((value) => {
        s.trackpadFeelPreset = normalizeTrackpadFeelPreset(value);
        return save();
      });
    });
    new Setting(el)
      .setName(t("settingsTrackpadPanGain"))
      .setDesc(t("settingsTrackpadPanGainDesc"))
      .addSlider((sl) =>
        sl.setLimits(0.45, 1.4, 0.05).setValue(s.trackpadPanGain).setDynamicTooltip().onChange((v) => ((s.trackpadPanGain = v), save())),
      );
    new Setting(el)
      .setName(t("settingsSummaryCardMode"))
      .setDesc(t("settingsSummaryCardModeDesc"))
      .addToggle((tg) =>
        tg.setValue(s.summaryCardMode).onChange(async (v) => {
          s.summaryCardMode = v;
          await save();
          this.host.forEachController((c) => c.refreshSummaryCards?.());
        }),
      );
    new Setting(el)
      .setName(t("settingsExternalLinksBadge"))
      .addToggle((tg) =>
        tg.setValue(s.showExternalLinksBadge).onChange(async (v) => {
          s.showExternalLinksBadge = v;
          await save();
          this.host.forEachController((c) => c.refreshSummaryCards?.());
        }),
      );
  }
}
