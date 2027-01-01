import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, normalizePluginState } from "../src/core/state-model";
import {
  DEFAULT_SUMMARY_SETTINGS,
  extractFirstParagraphSnippet,
  extractHeadingSectionSnippet,
  extractSummaryBodyContent,
  needsBodyRead,
  parseCsvTokens,
  resolveFrontmatterSummary,
  resolveSummaryFields,
  resolveSummarySettings,
} from "../src/core/summary-source";

describe("summary-source core model", () => {
  it("defaults strictly to frontmatter `summary` and pure first-paragraph fallback", () => {
    expect(DEFAULT_SETTINGS.summarySource).toBe("frontmatter");
    expect(DEFAULT_SETTINGS.summaryFieldPreset).toBe("summary");
    expect(DEFAULT_SETTINGS.summaryCustomFields).toBe("");
    expect(DEFAULT_SETTINGS.summaryFallback).toBe("first-paragraph");
    expect(DEFAULT_SETTINGS.summaryHeadingNames).toBe("");

    // Default does NOT auto-match `description` or `brief`
    const onlyDesc = resolveFrontmatterSummary({ description: "Web clipper desc", brief: "Brief text" }, DEFAULT_SUMMARY_SETTINGS);
    expect(onlyDesc).toEqual({ writeKey: "summary", editable: true, editValue: "" });

    const withSummary = resolveFrontmatterSummary({ summary: "  Hello\n  world  " }, DEFAULT_SUMMARY_SETTINGS);
    expect(withSummary).toEqual({
      text: "Hello world",
      matchedKey: "summary",
      writeKey: "summary",
      editable: true,
      editValue: "Hello world",
    });
  });

  it("supports preset fields and custom CSV fallback chains with in-place writeback", () => {
    expect(resolveSummaryFields({ summaryFieldPreset: "description", summaryCustomFields: "" })).toEqual(["description"]);
    expect(resolveSummaryFields({ summaryFieldPreset: "abstract", summaryCustomFields: "" })).toEqual(["abstract"]);
    expect(resolveSummaryFields({ summaryFieldPreset: "custom", summaryCustomFields: " 简介， summary , description, 简介 " }))
      .toEqual(["简介", "summary", "description"]);
    expect(resolveSummaryFields({ summaryFieldPreset: "custom", summaryCustomFields: " , " })).toEqual(["summary"]);

    const customSettings = { summaryFieldPreset: "custom" as const, summaryCustomFields: "摘要, summary, description" };
    // Matches second field -> writeKey targets matched key in-place
    const hitSecond = resolveFrontmatterSummary({ description: "From desc" }, customSettings);
    expect(hitSecond).toEqual({
      text: "From desc",
      matchedKey: "description",
      writeKey: "description",
      editable: true,
      editValue: "From desc",
    });
    // Matches none -> writeKey targets first/primary key
    const hitNone = resolveFrontmatterSummary({}, customSettings);
    expect(hitNone).toEqual({ writeKey: "摘要", editable: true, editValue: "" });
  });

  it("formats non-string frontmatter values safely as read-only", () => {
    const arrRes = resolveFrontmatterSummary(
      { keywords: ["[[Alpha|A]]", "Beta", 42] },
      { summaryFieldPreset: "custom", summaryCustomFields: "keywords" },
    );
    expect(arrRes.text).toBe("A · Beta · 42");
    expect(arrRes.editable).toBe(false);
    expect(arrRes.matchedKey).toBe("keywords");

    const numRes = resolveFrontmatterSummary(
      { rating: 5 },
      { summaryFieldPreset: "custom", summaryCustomFields: "rating" },
    );
    expect(numRes.text).toBe("5");
    expect(numRes.editable).toBe(false);
  });

  it("extracts pure first body paragraph without hardcoded heading heuristics", () => {
    const md = [
      "---",
      "summary: frontmatter value",
      "---",
      "# Main Title",
      "",
      "![[cover.png]]",
      "<!-- comment -->",
      "```ts",
      "const ignored = true;",
      "```",
      "First real paragraph line one",
      "and line two with [[Target|alias]].",
      "",
      "## 个人见解",
      "Should NOT jump ahead of the first paragraph.",
    ].join("\n");

    expect(extractFirstParagraphSnippet(md)).toBe("First real paragraph line one and line two with alias.");
  });

  it("extracts bullet lists cleanly when first block is a list", () => {
    const md = "# Notes\n- First item\n- Second item\n\nLater paragraph";
    expect(extractFirstParagraphSnippet(md)).toBe("First item · Second item");
  });

  it("extracts specified heading section in priority order and ignores fenced headings", () => {
    const md = [
      "---",
      "title: Demo",
      "---",
      "Intro paragraph.",
      "```md",
      "## TL;DR",
      "Fake fenced content",
      "```",
      "## Overview",
      "Overview content.",
      "## Summary",
      "Real summary content.",
      "## Next",
      "Other content.",
    ].join("\n");

    expect(extractHeadingSectionSnippet(md, "TL;DR, Summary, Overview")).toBe("Real summary content.");
    expect(extractHeadingSectionSnippet(md, "## Overview")).toBe("Overview content.");
    expect(extractHeadingSectionSnippet(md, "Missing")).toBe("");
  });

  it("evaluates needsBodyRead and extractSummaryBodyContent across all source and fallback modes", () => {
    const md = "# Title\n\nFirst paragraph.\n\n## TL;DR\nShort take.";

    const titleOnly = resolveSummarySettings({ summarySource: "title-only" });
    expect(needsBodyRead(titleOnly, false)).toBe(false);
    expect(extractSummaryBodyContent(md, titleOnly)).toBe("");

    const fmEmpty = resolveSummarySettings({ summarySource: "frontmatter", summaryFallback: "empty" });
    expect(needsBodyRead(fmEmpty, false)).toBe(false);
    expect(extractSummaryBodyContent(md, fmEmpty)).toBe("");

    const fmHeading = resolveSummarySettings({ summarySource: "frontmatter", summaryFallback: "heading", summaryHeadingNames: "TL;DR" });
    expect(needsBodyRead(fmHeading, true)).toBe(false);
    expect(needsBodyRead(fmHeading, false)).toBe(true);
    expect(extractSummaryBodyContent(md, fmHeading)).toBe("Short take.");

    const headingMode = resolveSummarySettings({ summarySource: "heading", summaryHeadingNames: "Missing", summaryFallback: "first-paragraph" });
    expect(extractSummaryBodyContent(md, headingMode)).toBe("First paragraph.");

    const headingModeEmpty = resolveSummarySettings({ summarySource: "heading", summaryHeadingNames: "Missing", summaryFallback: "empty" });
    expect(extractSummaryBodyContent(md, headingModeEmpty)).toBe("");

    const bodyMode = resolveSummarySettings({ summarySource: "body" });
    expect(needsBodyRead(bodyMode, true)).toBe(true);
    expect(extractSummaryBodyContent(md, bodyMode)).toBe("First paragraph.");
  });

  it("sanitizes legacy and malformed settings cleanly in normalizePluginState", () => {
    expect(parseCsvTokens("a, b，TL;DR\ne")).toEqual(["a", "b", "TL;DR", "e"]);
    const migrated = normalizePluginState({ settings: { summaryCardMode: false, fingerDraw: false } });
    expect(migrated.settings).toEqual({
      ...DEFAULT_SETTINGS,
      summaryCardMode: false,
      fingerDraw: false,
    });

    const invalid = normalizePluginState({
      settings: {
        summarySource: "bogus",
        summaryFieldPreset: "auto",
        summaryFallback: "invalid",
        summaryCustomFields: 123,
        summaryHeadingNames: null,
      },
    });
    expect(invalid.settings).toEqual(DEFAULT_SETTINGS);
  });
});
