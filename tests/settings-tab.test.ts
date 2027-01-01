import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type Settings } from "../src/core/state-model";

const { platformState, MockEl, recorded } = vi.hoisted(() => {
  class MockEl {
    children: MockEl[] = [];
    cls = "";
    text = "";
    open = false;
    listeners = new Map<string, Array<() => void>>();
    constructor(public tag = "div", cls = "", text = "") {
      this.cls = cls;
      this.text = text;
    }
    empty() { this.children = []; }
    addClass(c: string) { if (c && !this.cls.split(" ").includes(c)) this.cls = `${this.cls} ${c}`.trim(); }
    removeClass(c: string) { this.cls = this.cls.split(" ").filter((x) => x && x !== c).join(" "); }
    toggleClass(c: string, on: boolean) { if (on) this.addClass(c); else this.removeClass(c); }
    hasClass(c: string) { return this.cls.split(" ").includes(c); }
    createDiv({ cls = "", text = "" } = {}) {
      const child = new MockEl("div", cls, text);
      this.children.push(child);
      return child;
    }
    createSpan({ cls = "", text = "" } = {}) {
      const child = new MockEl("span", cls, text);
      this.children.push(child);
      return child;
    }
    createEl(tag: string, { cls = "", text = "" } = {}) {
      const child = new MockEl(tag, cls, text);
      this.children.push(child);
      return child;
    }
    addEventListener(type: string, fn: () => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
  }

  interface RecordedSetting {
    name: string;
    desc: string;
    heading: boolean;
    el: MockEl;
    onToggle?: (v: boolean) => unknown;
    onDropdown?: (v: string) => unknown;
    onText?: (v: string) => unknown;
    onSlider?: (v: number) => unknown;
    dropdownOptions: string[];
    dynamicTooltip: boolean;
  }

  return {
    platformState: { isMobile: false },
    MockEl,
    recorded: [] as RecordedSetting[],
  };
});

vi.mock("obsidian", () => ({
  Platform: platformState,
  requireApiVersion: () => true,
  getLanguage: () => "en",
  getIcon: () => true,
  setIcon: vi.fn(),
  PluginSettingTab: class {
    containerEl = new MockEl("div");
    update = vi.fn();
    refreshDomState = vi.fn();
    hide() {}
  },
  Setting: class {
    settingEl: InstanceType<typeof MockEl>;
    record: (typeof recorded)[number];
    constructor(parent: InstanceType<typeof MockEl>) {
      this.settingEl = parent.createDiv({ cls: "setting-item" });
      this.record = { name: "", desc: "", heading: false, el: this.settingEl, dropdownOptions: [], dynamicTooltip: false };
      recorded.push(this.record);
    }
    setName(name: string) { this.record.name = name; return this; }
    setDesc(desc: string) { this.record.desc = desc; return this; }
    setHeading() { this.record.heading = true; return this; }
    addToggle(cb: (tg: unknown) => void) {
      const api = {
        setValue: () => api,
        onChange: (fn: (v: boolean) => unknown) => { this.record.onToggle = fn; return api; },
      };
      cb(api);
      return this;
    }
    addDropdown(cb: (dd: unknown) => void) {
      const api = {
        addOption: (k: string) => { this.record.dropdownOptions.push(k); return api; },
        setValue: () => api,
        onChange: (fn: (v: string) => unknown) => { this.record.onDropdown = fn; return api; },
      };
      cb(api);
      return this;
    }
    addText(cb: (tx: unknown) => void) {
      const api = {
        setPlaceholder: () => api,
        setValue: () => api,
        onChange: (fn: (v: string) => unknown) => { this.record.onText = fn; return api; },
      };
      cb(api);
      return this;
    }
    addSlider(cb: (sl: unknown) => void) {
      const api = {
        setLimits: () => api,
        setValue: () => api,
        setDynamicTooltip: () => { this.record.dynamicTooltip = true; return api; },
        onChange: (fn: (v: number) => unknown) => { this.record.onSlider = fn; return api; },
      };
      cb(api);
      return this;
    }
  },
}));

import { CanvasFreeformSettingTab } from "../src/ui/settings-tab";

function mountTab(overrides: Partial<Settings> = {}, isMobile = false) {
  recorded.length = 0;
  platformState.isMobile = isMobile;
  const settings: Settings = { ...DEFAULT_SETTINGS, ...overrides };
  const saveSettings = vi.fn(async () => {});
  const refreshSummaryCards = vi.fn();
  const applyGrid = vi.fn();
  const syncToolClasses = vi.fn();
  const host = {
    app: {},
    settings,
    saveSettings,
    forEachController: (fn: (c: { applyGrid(): void; syncToolClasses(): void; refreshSummaryCards(): void }) => void) =>
      fn({ applyGrid, syncToolClasses, refreshSummaryCards }),
  };
  const tab = new CanvasFreeformSettingTab({} as never, host as never);
  tab.display();
  const byName = (name: string) => [...recorded].reverse().find((r) => r.name === name);
  return { tab, settings, saveSettings, refreshSummaryCards, applyGrid, syncToolClasses, byName };
}

describe("CanvasFreeformSettingTab", () => {
  it("groups settings with conditional visibility and updates summary bindings live", async () => {
    const { settings, byName, refreshSummaryCards } = mountTab();

    expect(byName("Cards and canvas")?.heading).toBe(true);
    expect(byName("Drawing")?.heading).toBe(true);
    expect(byName("Pointer and trackpad")?.heading).toBe(true);

    // Default bound property is `summary` (no `auto` option); custom input starts hidden
    expect(byName("Bound property")?.dropdownOptions).toEqual(["summary", "description", "brief", "abstract", "tldr", "custom"]);
    expect(byName("Custom property name")?.el.hasClass("is-hidden")).toBe(true);
    expect(byName("Trackpad pan speed")?.dynamicTooltip).toBe(false);
    expect(byName("Trackpad pan speed")?.el.hasClass("is-hidden")).toBe(true);

    // Switching to custom reveals custom input without full tab rebuild
    await byName("Bound property")!.onDropdown!("custom");
    expect(settings.summaryFieldPreset).toBe("custom");
    expect(byName("Custom property name")?.el.hasClass("is-hidden")).toBe(false);
    expect(refreshSummaryCards).toHaveBeenCalledTimes(1);

    // Switching to heading source normalizes heading fallback cleanly
    await byName("When empty")!.onDropdown!("heading");
    expect(byName("Heading name")?.el.hasClass("is-hidden")).toBe(false);
    await byName("Summary source")!.onDropdown!("heading");
    expect(settings.summaryFallback).toBe("first-paragraph");
    expect(byName("When empty")?.dropdownOptions).toEqual(["first-paragraph", "empty"]);

    // Switching trackpad feel to native reveals speed slider
    await byName("Trackpad feel")!.onDropdown!("native");
    expect(byName("Trackpad pan speed")?.el.hasClass("is-hidden")).toBe(false);
  });

  it("collapses desktop pointer settings into a disclosure on mobile", () => {
    const { tab, byName } = mountTab({}, true);
    expect(byName("Pointer and trackpad")).toBeUndefined();
    const container = tab.containerEl as unknown as InstanceType<typeof MockEl>;
    const disclosures = container.children.filter((c) => c.tag === "details");
    expect(disclosures).toHaveLength(1);
    expect(disclosures[0].open).toBe(false);
  });

  it("exposes declarative getSettingDefinitions() and syncs side effects via setControlValue()", async () => {
    const { tab, settings, refreshSummaryCards, applyGrid, syncToolClasses } = mountTab();
    const defs = tab.getSettingDefinitions();
    expect(defs).toHaveLength(3);
    expect(tab.getControlValue("summaryFieldPreset")).toBe("summary");

    await tab.setControlValue("showGrid", false);
    expect(settings.showGrid).toBe(false);
    expect(applyGrid).toHaveBeenCalledTimes(1);

    await tab.setControlValue("wheelMode", "mouse");
    expect(syncToolClasses).toHaveBeenCalledTimes(1);
    expect(tab.refreshDomState).toHaveBeenCalled();

    await tab.setControlValue("summaryFallback", "heading");
    await tab.setControlValue("summarySource", "heading");
    expect(settings.summaryFallback).toBe("first-paragraph");
    expect(refreshSummaryCards).toHaveBeenCalledTimes(2);
    expect(tab.update).toHaveBeenCalledTimes(1);
  });
});
