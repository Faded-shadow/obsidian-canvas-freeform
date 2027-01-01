import { sanitizeRecallLine } from "@spatial-atlas/engine";

export const SUMMARY_SOURCE_MODES = ["frontmatter", "heading", "body", "title-only"] as const;
export type SummarySourceMode = typeof SUMMARY_SOURCE_MODES[number];

export const SUMMARY_FIELD_PRESETS = ["summary", "description", "brief", "abstract", "tldr", "custom"] as const;
export type SummaryFieldPreset = typeof SUMMARY_FIELD_PRESETS[number];

export const SUMMARY_FALLBACK_MODES = ["first-paragraph", "heading", "empty"] as const;
export type SummaryFallbackMode = typeof SUMMARY_FALLBACK_MODES[number];

export interface SummarySettings {
  summarySource: SummarySourceMode;
  summaryFieldPreset: SummaryFieldPreset;
  summaryCustomFields: string;
  summaryFallback: SummaryFallbackMode;
  summaryHeadingNames: string;
}

export const DEFAULT_SUMMARY_SETTINGS: SummarySettings = {
  summarySource: "frontmatter",
  summaryFieldPreset: "summary",
  summaryCustomFields: "",
  summaryFallback: "first-paragraph",
  summaryHeadingNames: "",
};

export interface ResolvedFrontmatterSummary {
  text?: string;
  matchedKey?: string;
  writeKey: string;
  editable: boolean;
  editValue: string;
}

const MAX_SNIPPET_LENGTH = 140;

export function cleanSummaryText(raw: string): string {
  return raw.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();
}

export function parseCsvTokens(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，\r\n]+/)) {
    const clean = part.trim();
    if (clean && !seen.has(clean)) { seen.add(clean); out.push(clean); }
  }
  return out;
}

export function resolveSummarySettings(raw?: Partial<SummarySettings>): SummarySettings {
  return {
    summarySource: SUMMARY_SOURCE_MODES.includes(raw?.summarySource as SummarySourceMode)
      ? (raw!.summarySource as SummarySourceMode) : DEFAULT_SUMMARY_SETTINGS.summarySource,
    summaryFieldPreset: SUMMARY_FIELD_PRESETS.includes(raw?.summaryFieldPreset as SummaryFieldPreset)
      ? (raw!.summaryFieldPreset as SummaryFieldPreset) : DEFAULT_SUMMARY_SETTINGS.summaryFieldPreset,
    summaryCustomFields: typeof raw?.summaryCustomFields === "string" ? raw.summaryCustomFields : "",
    summaryFallback: SUMMARY_FALLBACK_MODES.includes(raw?.summaryFallback as SummaryFallbackMode)
      ? (raw!.summaryFallback as SummaryFallbackMode) : DEFAULT_SUMMARY_SETTINGS.summaryFallback,
    summaryHeadingNames: typeof raw?.summaryHeadingNames === "string" ? raw.summaryHeadingNames : "",
  };
}

export function resolveSummaryFields(
  settings: Pick<SummarySettings, "summaryFieldPreset" | "summaryCustomFields">,
): string[] {
  if (settings.summaryFieldPreset === "custom") {
    const custom = parseCsvTokens(settings.summaryCustomFields);
    return custom.length > 0 ? custom : ["summary"];
  }
  return [settings.summaryFieldPreset];
}

export function summarySettingsSignature(settings: SummarySettings): string {
  return [
    settings.summarySource,
    settings.summaryFieldPreset,
    resolveSummaryFields(settings).join(","),
    settings.summaryFallback,
    parseCsvTokens(settings.summaryHeadingNames).join(","),
  ].join("|");
}

function truncateText(text: string, maxLen = MAX_SNIPPET_LENGTH): string {
  return text.length > maxLen ? `${text.slice(0, maxLen - 1).trimEnd()}…` : text;
}

function formatScalarList(items: readonly unknown[]): string {
  const parts: string[] = [];
  for (const item of items) {
    if (typeof item === "string") {
      const cleaned = sanitizeRecallLine(cleanSummaryText(item));
      if (cleaned) parts.push(cleaned);
    } else if (typeof item === "number" || typeof item === "boolean") {
      parts.push(String(item));
    }
  }
  return truncateText(parts.join(" · "));
}

/** Resolves bound frontmatter property for display and safe in-place writeback. */
export function resolveFrontmatterSummary(
  fm: Record<string, unknown> | undefined,
  settings: Pick<SummarySettings, "summaryFieldPreset" | "summaryCustomFields">,
): ResolvedFrontmatterSummary {
  const fields = resolveSummaryFields(settings);
  const primaryKey = fields[0] ?? "summary";
  if (!fm) return { writeKey: primaryKey, editable: true, editValue: "" };

  for (const key of fields) {
    const raw = fm[key];
    if (typeof raw === "string") {
      const clean = cleanSummaryText(raw);
      if (clean) return { text: clean, matchedKey: key, writeKey: key, editable: true, editValue: clean };
    } else if (Array.isArray(raw)) {
      const joined = formatScalarList(raw);
      if (joined) return { text: joined, matchedKey: key, writeKey: key, editable: false, editValue: "" };
    } else if (typeof raw === "number" || typeof raw === "boolean") {
      return { text: String(raw), matchedKey: key, writeKey: key, editable: false, editValue: "" };
    }
  }
  return { writeKey: primaryKey, editable: true, editValue: "" };
}

function stripFrontmatterLines(markdown: string): string[] {
  const lines = markdown.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return lines;
  for (let i = 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === "---" || t === "...") return lines.slice(i + 1);
  }
  return lines;
}

function nextFenceState(trimmed: string, fence: string): string | null {
  const m = /^(`{3,}|~{3,})/.exec(trimmed);
  if (!m) return null;
  return !fence ? m[1] : (m[1][0] === fence[0] && m[1].length >= fence.length ? "" : fence);
}

function isSkippableLine(trimmed: string): boolean {
  return !trimmed || trimmed.startsWith("![[") || /^!\[[^\]]*\]\([^)]*\)$/.test(trimmed)
    || /^<!--[\s\S]*-->$/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)
    || /^https?:\/\/\S+$/i.test(trimmed) || /^\|?[-:\s|]+\|?$/.test(trimmed);
}

function collectFirstBlock(lines: readonly string[]): string {
  const parts: string[] = [];
  let fence = "";
  let listBlock = false;
  let inComment = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const fenceNext = nextFenceState(trimmed, fence);
    if (fenceNext !== null) {
      if (!fence && parts.length > 0) break;
      fence = fenceNext;
      continue;
    }
    if (fence) continue;
    if (inComment) { if (trimmed.includes("-->")) inComment = false; continue; }
    if (trimmed.startsWith("<!--")) { if (!trimmed.includes("-->")) inComment = true; continue; }
    if (!trimmed || trimmed.startsWith("#") || isSkippableLine(trimmed)) {
      if (parts.length > 0) break;
      continue;
    }
    const isList = /^(?:[-*+]|\d+[.)])\s+/.test(trimmed);
    const cleaned = sanitizeRecallLine(isList ? trimmed.replace(/^\d+[.)]\s+/, "") : trimmed);
    if (!cleaned || /^https?:\/\/\S+$/i.test(cleaned)) continue;
    if (parts.length === 0) listBlock = isList;
    parts.push(cleaned);
    if (parts.join(listBlock || isList ? " · " : " ").length >= MAX_SNIPPET_LENGTH) break;
  }
  return truncateText(parts.join(listBlock ? " · " : " "));
}

/** Extracts the first non-empty body paragraph/block after frontmatter without hardcoded heading rules. */
export function extractFirstParagraphSnippet(markdown: string): string {
  return collectFirstBlock(stripFrontmatterLines(markdown));
}

function normalizeHeadingName(raw: string): string {
  return raw.trim().replace(/^#{1,6}\s+/, "").replace(/\s+#*$/, "").trim().toLowerCase();
}

/** Extracts the first block under the highest-priority matching Markdown heading. */
export function extractHeadingSectionSnippet(markdown: string, rawHeadingNames: string): string {
  const targets = parseCsvTokens(rawHeadingNames).map(normalizeHeadingName).filter(Boolean);
  if (targets.length === 0) return "";
  const lines = stripFrontmatterLines(markdown);
  const sections = new Map<string, string[]>();
  let fence = "";
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const fenceNext = nextFenceState(trimmed, fence);
    if (fenceNext !== null) { fence = fenceNext; continue; }
    if (fence) continue;
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed);
    if (!heading) continue;
    const level = heading[1].length;
    const name = normalizeHeadingName(heading[2]);
    if (!targets.includes(name) || sections.has(name)) continue;
    const body: string[] = [];
    let innerFence = "";
    for (let k = i + 1; k < lines.length; k++) {
      const t = lines[k].trim();
      const innerNext = nextFenceState(t, innerFence);
      if (innerNext !== null) innerFence = innerNext;
      else if (!innerFence) {
        const nextHeading = /^(#{1,6})\s+/.exec(t);
        if (nextHeading && nextHeading[1].length <= level) break;
      }
      body.push(lines[k]);
    }
    sections.set(name, body);
  }
  for (const target of targets) {
    const body = sections.get(target);
    const text = body ? collectFirstBlock(body) : "";
    if (text) return text;
  }
  return "";
}

export function needsBodyRead(settings: SummarySettings, hasExplicitFrontmatter: boolean): boolean {
  if (settings.summarySource === "title-only") return false;
  if (settings.summarySource === "body") return true;
  if (settings.summarySource === "heading") {
    return parseCsvTokens(settings.summaryHeadingNames).length > 0 || settings.summaryFallback === "first-paragraph";
  }
  if (hasExplicitFrontmatter || settings.summaryFallback === "empty") return false;
  return settings.summaryFallback === "heading" ? parseCsvTokens(settings.summaryHeadingNames).length > 0 : true;
}

export function extractSummaryBodyContent(markdown: string, settings: SummarySettings): string {
  if (settings.summarySource === "title-only") return "";
  if (settings.summarySource === "body") return extractFirstParagraphSnippet(markdown);
  if (settings.summarySource === "heading") {
    const fromHeading = extractHeadingSectionSnippet(markdown, settings.summaryHeadingNames);
    return fromHeading || (settings.summaryFallback === "first-paragraph" ? extractFirstParagraphSnippet(markdown) : "");
  }
  if (settings.summaryFallback === "empty") return "";
  if (settings.summaryFallback === "heading") return extractHeadingSectionSnippet(markdown, settings.summaryHeadingNames);
  return extractFirstParagraphSnippet(markdown);
}
