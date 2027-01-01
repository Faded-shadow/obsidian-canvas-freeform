import { Platform, type SettingDefinitionItem, type SettingGroupItem } from "obsidian";
import {
  ACTIVE_TRACKPAD_PRESETS,
  normalizeTrackpadFeelPreset,
  type ActiveTrackpadPreset,
} from "@spatial-atlas/engine";
import { DEFAULT_SETTINGS, type Settings } from "../core/state-model";
import type { SummarySourceMode } from "../core/summary-source";
import { t, type I18nKey } from "../i18n";

export type SettingKey = keyof Settings;

export const FEEL_LABELS: Record<ActiveTrackpadPreset, I18nKey> = {
  "pg-linear-calm": "feel-pg-linear-calm",
  "pg-linear-mac": "feel-pg-linear-mac",
  "arch-damped": "feel-arch-damped",
  "pg-flight": "feel-pg-flight",
  native: "feel-native",
};

export const STANDARD_SUMMARY_FIELDS = ["summary", "description", "brief", "abstract", "tldr"] as const;

function feelOptions(): Record<string, string> {
  const options: Record<string, string> = {};
  for (const preset of ACTIVE_TRACKPAD_PRESETS) options[preset] = t(FEEL_LABELS[preset]);
  return options;
}

function summaryFieldOptions(): Record<string, string> {
  const options: Record<string, string> = {};
  for (const field of STANDARD_SUMMARY_FIELDS) options[field] = field;
  options.custom = t("settingsSummaryFieldCustom");
  return options;
}

function summaryFallbackOptions(source: SummarySourceMode): Record<string, string> {
  const options: Record<string, string> = {
    "first-paragraph": t("settingsSummaryFallbackFirstPara"),
  };
  if (source === "frontmatter") options.heading = t("settingsSummaryFallbackHeading");
  options.empty = t("settingsSummaryFallbackEmpty");
  return options;
}

/** Declarative setting definitions for Obsidian 1.13+ (enables native Settings Search). */
export function buildSettingDefinitions(s: Settings): SettingDefinitionItem<SettingKey>[] {
  const cardsVisible = () => s.summaryCardMode;
  const isFrontmatter = () => s.summaryCardMode && s.summarySource === "frontmatter";
  const isHeadingSource = () => s.summaryCardMode && s.summarySource === "heading";
  const needsHeadings = () =>
    s.summaryCardMode && (s.summarySource === "heading" || (s.summarySource === "frontmatter" && s.summaryFallback === "heading"));

  const fingerDrawItem: SettingGroupItem<SettingKey> = {
    name: t("settingsFingerDraw"),
    control: { type: "toggle", key: "fingerDraw", defaultValue: DEFAULT_SETTINGS.fingerDraw },
  };
  const drawingFolderItem: SettingGroupItem<SettingKey> = {
    name: t("settingsFolder"),
    desc: t("settingsFolderDesc"),
    control: { type: "folder", key: "drawingFolder", defaultValue: DEFAULT_SETTINGS.drawingFolder, includeRoot: true },
  };

  const mousePageItems: SettingDefinitionItem<SettingKey>[] = [
    {
      type: "group",
      items: [
        { name: t("settingsDoubleClickBox"), control: { type: "toggle", key: "doubleClickBoxSelect", defaultValue: DEFAULT_SETTINGS.doubleClickBoxSelect } },
        { name: t("settingsMiddleClickPan"), control: { type: "toggle", key: "middleClickPan", defaultValue: DEFAULT_SETTINGS.middleClickPan } },
        { name: t("settingsRightClickPan"), control: { type: "toggle", key: "rightClickPan", defaultValue: DEFAULT_SETTINGS.rightClickPan } },
        { name: t("settingsMouse"), desc: t("settingsMouseDesc"), control: { type: "toggle", key: "mouseGestures", defaultValue: DEFAULT_SETTINGS.mouseGestures } },
      ],
    },
  ];

  const pointerItems: SettingGroupItem<SettingKey>[] = [
    {
      name: t("settingsWheelMode"),
      control: {
        type: "dropdown",
        key: "wheelMode",
        defaultValue: DEFAULT_SETTINGS.wheelMode,
        options: {
          auto: t("settingsWheelAuto"),
          trackpad: t("settingsWheelTrackpad"),
          mouse: t("settingsWheelMouse"),
        },
      },
    },
    {
      name: t("settingsTrackpadAutoSelect"),
      desc: t("settingsTrackpadAutoSelectDesc"),
      visible: () => s.wheelMode !== "mouse",
      control: { type: "toggle", key: "trackpadAutoSelect", defaultValue: DEFAULT_SETTINGS.trackpadAutoSelect },
    },
    {
      name: t("settingsTrackpadFeel"),
      visible: () => s.wheelMode !== "mouse",
      control: { type: "dropdown", key: "trackpadFeelPreset", defaultValue: DEFAULT_SETTINGS.trackpadFeelPreset, options: feelOptions() },
    },
    {
      name: t("settingsTrackpadPanGain"),
      visible: () => s.wheelMode !== "mouse" && normalizeTrackpadFeelPreset(s.trackpadFeelPreset) === "native",
      control: { type: "slider", key: "trackpadPanGain", defaultValue: DEFAULT_SETTINGS.trackpadPanGain, min: 0.45, max: 1.4, step: 0.05 },
    },
    { type: "page", name: t("settingsMouseGroup"), items: mousePageItems },
  ];

  const pointerSection: SettingDefinitionItem<SettingKey> = Platform.isMobile
    ? { type: "page", name: t("settingsDesktopPointer"), items: [{ type: "group", items: pointerItems }] }
    : { type: "group", heading: t("settingsSectionPointer"), items: pointerItems };

  return [
    {
      type: "group",
      heading: t("settingsSectionCards"),
      items: [
        { name: t("settingsSummaryCardMode"), desc: t("settingsSummaryCardModeDesc"), control: { type: "toggle", key: "summaryCardMode", defaultValue: DEFAULT_SETTINGS.summaryCardMode } },
        {
          name: t("settingsSummarySource"),
          visible: cardsVisible,
          control: {
            type: "dropdown",
            key: "summarySource",
            defaultValue: DEFAULT_SETTINGS.summarySource,
            options: {
              frontmatter: t("settingsSummarySourceFrontmatter"),
              heading: t("settingsSummarySourceHeading"),
              body: t("settingsSummarySourceBody"),
              "title-only": t("settingsSummarySourceTitleOnly"),
            },
          },
        },
        {
          name: t("settingsSummaryField"),
          visible: isFrontmatter,
          control: { type: "dropdown", key: "summaryFieldPreset", defaultValue: DEFAULT_SETTINGS.summaryFieldPreset, options: summaryFieldOptions() },
        },
        {
          name: t("settingsSummaryCustomFields"),
          desc: t("settingsSummaryCustomFieldsDesc"),
          visible: () => isFrontmatter() && s.summaryFieldPreset === "custom",
          control: { type: "text", key: "summaryCustomFields", defaultValue: "", placeholder: "summary, description" },
        },
        {
          name: t("settingsSummaryFallback"),
          visible: () => isFrontmatter() || isHeadingSource(),
          control: { type: "dropdown", key: "summaryFallback", defaultValue: DEFAULT_SETTINGS.summaryFallback, options: summaryFallbackOptions(s.summarySource) },
        },
        {
          name: t("settingsSummaryHeadings"),
          desc: t("settingsSummaryHeadingsDesc"),
          visible: needsHeadings,
          control: { type: "text", key: "summaryHeadingNames", defaultValue: "", placeholder: "Summary, TL;DR" },
        },
        { name: t("settingsExternalLinksBadge"), control: { type: "toggle", key: "showExternalLinksBadge", defaultValue: DEFAULT_SETTINGS.showExternalLinksBadge } },
        { name: t("settingsGrid"), control: { type: "toggle", key: "showGrid", defaultValue: DEFAULT_SETTINGS.showGrid } },
      ],
    },
    {
      type: "group",
      heading: t("settingsSectionDrawing"),
      items: Platform.isMobile ? [fingerDrawItem, drawingFolderItem] : [drawingFolderItem, fingerDrawItem],
    },
    pointerSection,
  ];
}
