export type ExternalLinkRole = "up" | "down" | "related" | "mention";

export interface ExternalLinkEntry {
	path: string;
	label: string;
	role: ExternalLinkRole;
}

export interface GroupedExternalLinks {
	up: ExternalLinkEntry[];
	down: ExternalLinkEntry[];
	related: ExternalLinkEntry[];
	mention: ExternalLinkEntry[];
	total: number;
}

export interface CardVisualSpec {
	accentColor: string;
	borderColor: string;
	hasExplicitNodeColor: boolean;
	headerBgAlpha: number;
	headerBorderAlpha: number;
	bodyTintAlpha: number;
}

export const CANVAS_PRESET_COLORS: Record<string, string> = {
	"1": "#e93147",
	"2": "#ec7500",
	"3": "#e0ac00",
	"4": "#08b94e",
	"5": "#00bfbc",
	"6": "#7852ee",
};

export const NOTE_TYPE_COLORS: Record<string, string> = {
	canvas: "#2dd4bf",
	project: "#7f6df2",
	moc: "#7f6df2",
	source: "#38bdf8",
	resource: "#38bdf8",
	note: "#60a5fa",
	log: "#60a5fa",
	card: "#a78bfa",
	"card-concept": "#a78bfa",
	"card-entity": "#a78bfa",
	"card-relation": "#a78bfa",
	output: "#53b788",
};

/**
 * Normalizes legacy/granular note types into the 5 canonical knowledge types
 * (`project`, `source`, `note`, `card`, `output`, plus `canvas`).
 */
export function canonicalizeNoteType(raw: string | undefined): string {
	const norm = (raw ?? "").trim().toLowerCase();
	if (!norm) return "note";
	if (norm === "moc") return "project";
	if (norm === "resource") return "source";
	if (norm === "log") return "note";
	if (norm === "card" || norm.startsWith("card-")) return "card";
	return norm;
}

export function resolveCanvasColor(color: string | undefined, fallback: string): string {
	if (!color) return fallback;
	return CANVAS_PRESET_COLORS[color] ?? color;
}

/**
 * Canonical accent-color resolution shared across Spatial Atlas 2D Portals,
 * Spatial Atlas Sidebar Minimap, and Canvas Freeform Summary Cards:
 * explicit canvas `node.color` ALWAYS wins over note-type / atlas color.
 */
export function resolveNoteAccentColor(
	nodeColor: string | undefined,
	noteType: string | undefined,
	atlasNodeColor?: string | undefined
): string {
	if (nodeColor) {
		return CANVAS_PRESET_COLORS[nodeColor] ?? nodeColor;
	}
	if (atlasNodeColor) {
		return atlasNodeColor;
	}
	const key = (noteType ?? "note").trim().toLowerCase();
	return NOTE_TYPE_COLORS[key] ?? NOTE_TYPE_COLORS[canonicalizeNoteType(key)] ?? "#60a5fa";
}

/**
 * Unified visual token spec for `.md` note summary cards across Canvas Freeform (DOM)
 * and Spatial Atlas (Canvas 2D Portal / Sidebar), preventing color & border drift.
 */
export function resolveCardVisualSpec(params: {
	nodeColor?: string;
	noteType?: string;
	atlasNodeColor?: string;
	defaultBorderColor: string;
}): CardVisualSpec {
	const hasExplicitNodeColor = Boolean(params.nodeColor);
	const accentColor = resolveNoteAccentColor(params.nodeColor, params.noteType, params.atlasNodeColor);
	return {
		accentColor,
		borderColor: hasExplicitNodeColor ? accentColor : params.defaultBorderColor,
		hasExplicitNodeColor,
		headerBgAlpha: 0.16,
		headerBorderAlpha: 0.32,
		bodyTintAlpha: hasExplicitNodeColor ? 0.08 : 0,
	};
}

/**
 * Extracts explicit brief summary from YAML frontmatter.
 * Priority: `summary` -> `description` -> `brief`.
 */
export function extractFrontmatterSummary(fm: Record<string, unknown> | undefined): string | undefined {
	if (!fm) return undefined;
	for (const key of ["summary", "description", "brief"] as const) {
		const raw = fm[key];
		if (typeof raw === "string") {
			const clean = raw.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();
			if (clean) return clean;
		}
	}
	return undefined;
}

export function extractWikilinkTargets(raw: unknown): string[] {
	const arr = Array.isArray(raw) ? raw : [raw];
	const out: string[] = [];
	for (const item of arr) {
		if (typeof item !== "string") continue;
		const clean = item.trim().replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0]?.trim() ?? "";
		if (clean) out.push(clean);
	}
	return [...new Set(out)];
}

export function sanitizeRecallLine(line: string): string {
	const symbols: Record<string, string> = {
		triangle: "Δ", delta: "δ", alpha: "α", beta: "β", gamma: "γ", lambda: "λ", sigma: "σ", theta: "θ", pi: "π",
		le: "≤", leq: "≤", ge: "≥", geq: "≥", neq: "≠", approx: "≈", times: "×", cdot: "·", to: "→", rightarrow: "→",
		Rightarrow: "⇒", in: "∈", subset: "⊂", cup: "∪", cap: "∩", infty: "∞", sum: "∑", left: "", right: "",
	};
	let text = line.trim();
	if (/^\|?[-:\s|]+\|?$/.test(text)) return "";
	text = text
		.replace(/^(?:>\s*)+(?:\[![^\]]+\][+-]?\s*)?/, "")
		.replace(/^[-*+]\s+/, "")
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/!?\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
		.replace(/!?\[\[([^\]]+)\]\]/g, "$1");
	for (let i = 0; i < 8; i++) {
		text = text
			.replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, "$1/$2")
			.replace(/\\(?:text|mathrm)\{([^{}]*)\}/g, "$1");
	}
	return text
		.replace(/\\([A-Za-z]+)/g, (_, command: string) => symbols[command] ?? command)
		.replace(/\\([{}])/g, "$1")
		.replace(/[$*_`~{}]/g, "")
		.replace(/^\s*\|+|\|+\s*$/g, "")
		.replace(/\|/g, " · ")
		.replace(/(?:·\s*){2,}/g, "· ")
		.replace(/^\s*·\s*|\s*·\s*$/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

/**
 * Single canonical recall-snippet / fallback-summary extractor shared across
 * Spatial Atlas (main cards, portals, sidebar) and Canvas Freeform (summary cards).
 */
export function parseRecallSnippet(markdown: string, aliases: string[] = [], explicitSummary?: string): string {
	const cleanSummary = explicitSummary?.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();
	if (cleanSummary) return cleanSummary;
	const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
	const lines = body.split(/\r?\n/);
	const priorityHeaders = [
		/^#{1,3}\s*(个人见解|思考|个人反应)/,
		/^#{1,3}\s*(何时会想起它|提取线索|问题|触发问题)/,
		/^#{1,3}\s*(锚点与摘录|关键锚点|记录|简介|介绍|定义|概述)/,
	];
	for (const re of priorityHeaders) {
		const idx = lines.findIndex((l) => re.test(l.trim()));
		if (idx !== -1) {
			const text = collectSnippetLines(lines.slice(idx + 1));
			if (text) return text;
		}
	}
	const bodyText = collectSnippetLines(lines);
	if (bodyText) return bodyText;
	const cleanAliases = aliases.map((a) => a.trim()).filter(Boolean);
	if (cleanAliases.length > 0) {
		const joined = `印象词: ${cleanAliases.join(" · ")}`;
		return joined.length > 100 ? `${joined.slice(0, 98)}…` : joined;
	}
	return "";
}

export function extractFallbackSnippet(markdown: string, aliases: string[] = []): string {
	return parseRecallSnippet(markdown, aliases);
}

function collectSnippetLines(lines: string[]): string {
	const chunks: string[] = [];
	const formulas: string[] = [];
	let fence = "";
	let displayMath = false;
	for (const rawLine of lines) {
		const trimmed = rawLine.trim();
		const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
		if (fenceMatch) {
			const marker = fenceMatch[1]!;
			if (!fence) fence = marker;
			else if (marker[0] === fence[0] && marker.length >= fence.length) fence = "";
			continue;
		}
		if (fence || !trimmed) continue;
		if (trimmed.startsWith("#")) {
			if (chunks.length > 0 || formulas.length > 0) break;
			continue;
		}
		if (
			trimmed.startsWith("![[") ||
			trimmed.startsWith("url:") ||
			trimmed.startsWith("原 url") ||
			trimmed.startsWith("翻译：") ||
			/^[-*_]{3,}$/.test(trimmed) ||
			/^https?:\/\//i.test(trimmed)
		) {
			continue;
		}
		const isFormula = displayMath || /^\s*\$/.test(trimmed) || /^\\[a-zA-Z]+/.test(trimmed);
		if ((trimmed.match(/\$\$/g)?.length ?? 0) % 2) displayMath = !displayMath;
		const cleaned = sanitizeRecallLine(trimmed);
		if (!cleaned || /^https?:\/\//i.test(cleaned)) continue;
		if (cleaned.length >= (isFormula ? 1 : 4)) {
			(isFormula ? formulas : chunks).push(cleaned);
			if (chunks.join(" · ").length >= 116) break;
		}
	}
	const result = (chunks.length ? chunks : formulas).join(" · ");
	return result.length > 120 ? `${result.slice(0, 118)}…` : result;
}

const ROLE_PRIORITY: Record<ExternalLinkRole, number> = {
	up: 0,
	down: 1,
	related: 2,
	mention: 3,
};

export function groupExternalLinks(
	selfPath: string,
	inCanvasPaths: ReadonlySet<string>,
	candidates: readonly ExternalLinkEntry[]
): GroupedExternalLinks {
	const bestByPath = new Map<string, ExternalLinkEntry>();
	for (const entry of candidates) {
		if (!entry.path || entry.path === selfPath || inCanvasPaths.has(entry.path)) continue;
		const prev = bestByPath.get(entry.path);
		if (!prev || ROLE_PRIORITY[entry.role] < ROLE_PRIORITY[prev.role]) {
			bestByPath.set(entry.path, entry);
		}
	}
	const grouped: GroupedExternalLinks = { up: [], down: [], related: [], mention: [], total: 0 };
	for (const item of bestByPath.values()) {
		grouped[item.role].push(item);
		grouped.total++;
	}
	for (const key of ["up", "down", "related", "mention"] as const) {
		grouped[key].sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
	}
	return grouped;
}

/**
 * Word-boundary-aware CJK + Latin text line wrapper for Canvas 2D cards so English
 * words (e.g. `Delivery`) stay intact while CJK characters wrap naturally.
 */
export function wrapMixedTextLines(
	text: string,
	maxWidth: number,
	measureWidth: (s: string) => number,
	maxLines: number
): string[] {
	if (maxLines <= 0 || maxWidth <= 4 || !text) return [];
	const out: string[] = [];
	const paragraphs = text.split(/\r?\n/);

	const fitEllipsis = (line: string): string => {
		let cur = line.trimEnd();
		while (cur.length > 0 && measureWidth(`${cur}…`) > maxWidth) {
			cur = cur.slice(0, -1).trimEnd();
		}
		return `${cur}…`;
	};

	const tokenize = (para: string): string[] => {
		// Keep ASCII words/numbers together (with optional trailing punctuation/space), split CJK chars individually.
		return para.match(/[A-Za-z0-9_./+-]+[,.:;!?)]*\s*|\s+|[^\s]/g) ?? [];
	};

	for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
		const para = paragraphs[pIdx]!;
		if (!para) {
			if (out.length < maxLines) out.push("");
			continue;
		}
		const tokens = tokenize(para);
		let line = "";

		for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
			const tok = tokens[tIdx]!;
			const candidate = line ? `${line}${tok}` : tok.trimStart();
			if (measureWidth(candidate) <= maxWidth) {
				line = candidate;
				continue;
			}
			if (line) {
				if (out.length + 1 >= maxLines) {
					out.push(fitEllipsis(line));
					return out;
				}
				out.push(line.trimEnd());
				line = "";
			}
			const trimmed = tok.trimStart();
			if (measureWidth(trimmed) <= maxWidth) {
				line = trimmed;
			} else {
				// Single token exceeds maxWidth (e.g. very long URL/identifier): fallback char wrap
				let chunk = "";
				for (const ch of trimmed) {
					if (measureWidth(chunk + ch) > maxWidth && chunk) {
						if (out.length + 1 >= maxLines) {
							out.push(fitEllipsis(chunk));
							return out;
						}
						out.push(chunk);
						chunk = ch;
					} else {
						chunk += ch;
					}
				}
				line = chunk;
			}
		}

		if (line) {
			const hasMore = pIdx < paragraphs.length - 1;
			if (out.length + 1 >= maxLines && hasMore) {
				out.push(fitEllipsis(line));
				return out;
			}
			out.push(line.trimEnd());
			if (out.length >= maxLines) return out;
		}
	}

	return out;
}