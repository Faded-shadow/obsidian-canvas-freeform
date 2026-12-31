import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const CJK_RE = /[\u4e00-\u9fff]/;
const FORBIDDEN_CORE_GLOBALS = new Set([
  "window",
  "document",
  "localStorage",
  "navigator",
  "self",
  "HTMLElement",
  "DOMParser",
  "requestAnimationFrame",
  "cancelAnimationFrame",
]);

const ALLOWED_LOCAL_TARGETS = {
  "vendor-engine": new Set(["vendor-engine"]),
  core: new Set(["core", "vendor-engine"]),
  i18n: new Set(["i18n", "vendor-engine"]),
  contract: new Set(["core", "contract", "vendor-engine"]),
  interop: new Set(["core", "contract", "interop", "vendor-engine"]),
  "canvas-types": new Set(["core", "canvas-types", "vendor-engine"]),
  "canvas-adapter": new Set(["core", "canvas-types", "canvas-adapter", "vendor-engine"]),
  ui: new Set(["core", "i18n", "contract", "canvas-types", "canvas-adapter", "ui", "vendor-engine"]),
  controller: new Set(["core", "i18n", "contract", "canvas-types", "canvas-adapter", "ui", "vendor-engine"]),
  main: new Set(["core", "i18n", "contract", "interop", "canvas-types", "canvas-adapter", "ui", "controller", "vendor-engine"]),
};

function* walkSources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walkSources(file);
    else yield file;
  }
}

// Scan literal module specifiers, strings, template chunks, and identifiers without loading a TS compiler.
// Skips prose in comments and regexp literals, while inspecting expressions inside `${…}`.
export function tokens(text) {
  const result = [];
  const lex = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\.\.\.|[\w$]+|./gy;
  const regexLiteral = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*/y;
  const templatePart = /(?:\\[\s\S]|(?!\$\{|`)[^\\])*(\$\{|`)/y;
  let pos = 0;
  function scan(interpolation = false) {
    let depth = 0;
    while (pos < text.length) {
      lex.lastIndex = pos;
      const start = pos;
      const value = lex.exec(text)[0];
      pos = lex.lastIndex;
      if (/^\s|^\/[/\*]/.test(value)) continue;
      if (value === "/" && /^(?:[=(\[,:;!]|return|=>|>)$/.test(result.at(-1)?.value ?? "=")) {
        regexLiteral.lastIndex = start;
        if (regexLiteral.test(text)) { pos = regexLiteral.lastIndex; continue; }
      }
      if (value === "`") {
        let literal = true;
        const chunks = [];
        do {
          templatePart.lastIndex = pos;
          const part = templatePart.exec(text);
          if (!part) throw new Error("Unterminated template literal");
          chunks.push(part[0].slice(0, -part[1].length));
          pos = templatePart.lastIndex;
          if (part[1] === "`") break;
          literal = false;
          result.push({ value: "${", start });
          scan(true);
        } while (pos < text.length);
        result.push(
          literal
            ? { value: text.slice(start, pos), start }
            : { value: "`", start, templateChunks: chunks },
        );
        continue;
      }
      result.push({ value, start });
      if (value === "{") depth++;
      if (value === "}" && --depth < 0 && interpolation) return;
    }
  }
  scan();
  return result;
}

function classifyLayer(relName) {
  if (relName.startsWith("src/spatial-engine/")) return "vendor-engine";
  if (relName.startsWith("src/core/")) return "core";
  if (relName === "src/i18n.ts") return "i18n";
  if (relName === "src/plugin-contract.ts") return "contract";
  if (relName.startsWith("src/interop/")) return "interop";
  if (relName === "src/canvas-types.ts") return "canvas-types";
  if (relName.startsWith("src/ui/")) return "ui";
  if (relName === "src/controller.ts") return "controller";
  if (relName === "src/main.ts") return "main";
  if (/^src\/[^/]+\.[cm]?[jt]sx?$/.test(relName)) return "canvas-adapter";
  return null;
}

const lineLimitFor = (layer) => (layer === "main" || layer === "controller" || layer === "ui" ? 420 : 250);

function isAllowedExternal(layer, spec) {
  const isEngine = spec === "@spatial-atlas/engine" || spec.startsWith("@spatial-atlas/engine/");
  if (layer === "core") return isEngine;
  const isObsidian = spec === "obsidian" || spec.startsWith("obsidian/");
  return isEngine || isObsidian;
}

const isQuotedLiteral = (tok) => Boolean(tok && !tok.templateChunks && /^['"`]/.test(tok.value) && tok.value.length >= 2);

/** Detects files consisting exclusively of `import ...` and pass-through `export { ... }` / `export default <id>`. */
function isPassThroughBarrelModule(words) {
  if (words.length === 0) return true;
  let i = 0;
  let sawExport = false;
  while (i < words.length) {
    const tok = words[i].value;
    if (tok === ";") { i++; continue; }
    if (tok === "import" && words[i + 1]?.value !== "(") {
      i++;
      while (i < words.length) {
        if (isQuotedLiteral(words[i]) && (words[i - 1]?.value === "from" || words[i - 1]?.value === "import")) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (tok === "export") {
      sawExport = true;
      let k = i + 1;
      if (words[k]?.value === "type" && words[k + 1]?.value === "{") k++;
      if (words[k]?.value === "{") {
        k++;
        while (k < words.length && words[k].value !== "}") k++;
        k++;
        if (words[k]?.value === "from" && isQuotedLiteral(words[k + 1])) k += 2;
        i = k;
        continue;
      }
      if (words[k]?.value === "*") {
        while (k < words.length && !(words[k - 1]?.value === "from" && isQuotedLiteral(words[k]))) k++;
        i = k + 1;
        continue;
      }
      if (
        words[k]?.value === "default" &&
        /^[\w$]+$/.test(words[k + 1]?.value ?? "") &&
        !["function", "class", "async"].includes(words[k + 1].value)
      ) {
        const after = words[k + 2]?.value;
        if (after === undefined || after === ";" || after === "import" || after === "export") {
          i = k + 2;
          continue;
        }
      }
    }
    return false;
  }
  return sawExport || words.length === 0;
}

/** Collects translation keys referenced via `t(...)` calls and `I18nKey`-annotated lookup tables/constants. */
function collectReferencedI18n(words, exactKeys, templatePatterns) {
  for (let i = 0; i < words.length; i++) {
    const val = words[i].value;
    const prev = words[i - 1]?.value;

    // 1. Direct `t(...)` calls: literal `t("key")`, conditional `t(c ? "a" : "b")`, or `t(`prefix${x}suffix`)`
    if (val === "t" && words[i + 1]?.value === "(" && prev !== "." && prev !== "function") {
      let depth = 1;
      for (let k = i + 2; k < words.length && depth > 0; k++) {
        const tk = words[k];
        if (tk.value === "(") { depth++; continue; }
        if (tk.value === ")") { depth--; continue; }
        if (depth === 1 && isQuotedLiteral(tk)) {
          exactKeys.add(tk.value.slice(1, -1));
        } else if (depth === 1 && tk.templateChunks) {
          const prefix = tk.templateChunks[0] ?? "";
          const suffix = tk.templateChunks.at(-1) ?? "";
          if (prefix.length + suffix.length > 0) templatePatterns.push({ prefix, suffix });
        }
      }
    }

    // 2. `I18nKey`-typed lookup maps, arrays, or constants (`const MAP: Record<..., I18nKey> = { ... }`)
    if (val === ":") {
      let angle = 0, paren = 0, brace = 0, bracket = 0;
      let mentionsI18nKey = false;
      let eqIdx = -1;
      for (let k = i + 1; k < words.length; k++) {
        const tv = words[k].value;
        if (tv === "<") angle++;
        else if (tv === ">" && angle > 0) angle--;
        else if (tv === "(") paren++;
        else if (tv === ")") { if (paren === 0) break; paren--; }
        else if (tv === "{") brace++;
        else if (tv === "}") { if (brace === 0) break; brace--; }
        else if (tv === "[") bracket++;
        else if (tv === "]") { if (bracket === 0) break; bracket--; }
        else if (angle === 0 && paren === 0 && brace === 0 && bracket === 0) {
          if (tv === "=") { eqIdx = k; break; }
          if (tv === ";") break;
        }
        if (tv === "I18nKey") mentionsI18nKey = true;
      }
      if (mentionsI18nKey && eqIdx !== -1) {
        const init = words[eqIdx + 1];
        if (isQuotedLiteral(init)) {
          exactKeys.add(init.value.slice(1, -1));
        } else if (init?.value === "{" || init?.value === "[") {
          const open = init.value;
          const close = open === "{" ? "}" : "]";
          let depth = 1;
          for (let m = eqIdx + 2; m < words.length && depth > 0; m++) {
            const mv = words[m].value;
            if (mv === open) { depth++; continue; }
            if (mv === close) { depth--; continue; }
            if (isQuotedLiteral(words[m])) {
              // In `{ "not-i18n": "actual-i18n-key" }`, skip object property names before `:`
              if (open === "{" && depth === 1 && words[m + 1]?.value === ":") continue;
              exactKeys.add(words[m].value.slice(1, -1));
            }
          }
        }
      }
    }
  }
}

function extractLocaleKeys(words, dictName, errors) {
  for (let i = 0; i < words.length - 2; i++) {
    if (words[i].value !== "const" || words[i + 1].value !== dictName) continue;
    let eq = i + 2;
    while (eq < words.length && words[eq].value !== "=") eq++;
    if (words[eq + 1]?.value !== "{") continue;
    const keys = [];
    const seen = new Set();
    let depth = 1;
    for (let k = eq + 2; k < words.length && depth > 0; k++) {
      const tok = words[k].value;
      if (tok === "{") { depth++; continue; }
      if (tok === "}") { depth--; continue; }
      if (depth === 1 && words[k + 1]?.value === ":" && (k === eq + 2 || words[k - 1]?.value === ",")) {
        const key = /^['"`]/.test(tok) ? tok.slice(1, -1) : tok;
        if (seen.has(key)) errors.push(`src/i18n.ts: duplicate key "${key}" in ${dictName}`);
        seen.add(key);
        keys.push(key);
      }
    }
    return keys;
  }
  return null;
}

export function checkArchitecture(rootDir) {
  const srcDir = path.join(rootDir, "src");
  if (!existsSync(srcDir)) return { ok: false, errors: ["src: missing directory"], fileCount: 0, maxUiLines: 0, maxCoreLines: 0 };

  const relative = (file) => path.relative(rootDir, file).split(path.sep).join("/");
  const files = [...walkSources(srcDir)].sort();
  const graph = new Map(files.filter((file) => EXTENSIONS.includes(path.extname(file))).map((file) => [file, new Set()]));

  function resolveLocal(file, spec) {
    if (spec === "@spatial-atlas/engine") {
      const idx = path.join(rootDir, "src", "spatial-engine", "index.ts");
      return graph.has(idx) ? idx : null;
    }
    if (spec.startsWith("@spatial-atlas/engine/")) {
      const sub = spec.slice("@spatial-atlas/engine/".length).replace(/\.(?:[cm]?js|jsx)$/, "");
      const candidate = path.join(rootDir, "src", "spatial-engine", `${sub}.ts`);
      return graph.has(candidate) ? candidate : null;
    }
    const base = path.resolve(spec.startsWith(".") ? path.dirname(file) : rootDir, spec);
    if (graph.has(base)) return base;
    const stem = base.replace(/\.(?:[cm]?js|jsx)$/, "");
    for (const ext of EXTENSIONS) {
      for (const candidate of [stem + ext, path.join(base, "index" + ext)]) {
        if (graph.has(candidate)) return candidate;
      }
    }
    return null;
  }

  const errors = [];
  const referencedI18nKeys = new Set();
  const referencedI18nPatterns = [];
  let i18nWords = null;
  let maxUiLines = 0;
  let maxCoreLines = 0;

  for (const file of files) {
    const name = relative(file);
    const layer = classifyLayer(name);
    if (!layer) {
      errors.push(`${name}: unclassified architectural layer`);
      continue;
    }
    const text = readFileSync(file, "utf8");
    const lines = text.replace(/\r?\n$/, "").split("\n").length;
    if (layer !== "vendor-engine") {
      const limit = lineLimitFor(layer);
      if (limit === 420) maxUiLines = Math.max(maxUiLines, lines);
      else maxCoreLines = Math.max(maxCoreLines, lines);
      if (lines > limit) errors.push(`${name}: ${lines} lines (limit ${limit})`);
    }

    const deps = graph.get(file);
    if (!deps) continue;
    const words = tokens(text);
    if (name === "src/i18n.ts") {
      i18nWords = words;
    } else {
      collectReferencedI18n(words, referencedI18nKeys, referencedI18nPatterns);
    }

    if (layer !== "vendor-engine" && isPassThroughBarrelModule(words)) {
      errors.push(`${name}:1: pass-through barrel module (no local declarations or logic) is banned`);
    }

    for (const [i, tok] of words.entries()) {
      const { value, start } = tok;
      const prev = words[i - 1]?.value;
      const next = words[i + 1]?.value;
      const lineNo = () => text.slice(0, start).split("\n").length;
      const report = (reason) => errors.push(`${name}:${lineNo()}: ${reason}`);

      const isPropKey = (next === ":" || (next === "?" && words[i + 2]?.value === ":")) && ["{", ",", ";"].includes(prev);
      if (value === "any" && prev !== "." && !isPropKey) report("explicit any");

      // Invariant 1c: Ban DOM/Web globals in core/ (including property access like `globalThis.window`)
      if (layer === "core" && FORBIDDEN_CORE_GLOBALS.has(value) && prev !== "function" && !isPropKey) {
        report(`DOM global "${value}" is forbidden in core`);
      }

      // Invariant 6: Ban hardcoded CJK literals outside src/i18n.ts
      if (name !== "src/i18n.ts" && layer !== "vendor-engine") {
        if (isQuotedLiteral(tok) && CJK_RE.test(value)) {
          report(`hardcoded CJK string literal ${value} outside src/i18n.ts`);
        } else if (tok.templateChunks && tok.templateChunks.some((chunk) => CJK_RE.test(chunk))) {
          report("hardcoded CJK template literal outside src/i18n.ts");
        }
      }

      if (isQuotedLiteral(tok)) {
        const strVal = value.slice(1, -1);
        const isModuleSpec = prev === "from" || prev === "import" || (prev === "(" && ["import", "require"].includes(words[i - 2]?.value));
        if (!isModuleSpec) continue;

        // Invariant 2: Ban `export ... from "..."` re-export statements anywhere in src/
        if (prev === "from" && layer !== "vendor-engine") {
          let braceDepth = 0;
          for (let k = i - 2; k >= 0; k--) {
            const w = words[k].value;
            if (w === "}") { braceDepth++; continue; }
            if (w === "{") { braceDepth--; if (braceDepth < 0) break; continue; }
            if (braceDepth === 0 && (w === "import" || w === "export")) {
              if (w === "export") report(`re-export barrel (export ... from "${strVal}") is banned`);
              break;
            }
            if (braceDepth === 0 && w === ";") break;
          }
        }

        const target = resolveLocal(file, strVal);
        if (target) {
          deps.add(target);
          const targetName = relative(target);
          const targetLayer = classifyLayer(targetName);
          if (targetLayer && !ALLOWED_LOCAL_TARGETS[layer].has(targetLayer)) {
            report(`layer violation (${layer} -> ${targetLayer}: ${targetName})`);
          }
        } else if (strVal.startsWith(".")) {
          report(`unresolved local import "${strVal}"`);
        } else if (!isAllowedExternal(layer, strVal)) {
          report(`layer "${layer}" cannot import external "${strVal}"`);
        }
      }
    }
  }

  // Invariant 1b: Cycle detection across the full dependency graph
  const visited = new Set();
  const active = new Set();
  function detectCycles(file) {
    if (active.has(file)) {
      const stack = [...active];
      errors.push(`cycle: ${[...stack.slice(stack.indexOf(file)), file].map(relative).join(" -> ")}`);
      return;
    }
    if (visited.has(file)) return;
    visited.add(file);
    active.add(file);
    for (const target of graph.get(file) ?? []) detectCycles(target);
    active.delete(file);
  }
  for (const file of graph.keys()) detectCycles(file);

  // Invariant 3: Reachability from src/main.ts (no orphan modules)
  const mainEntry = path.join(rootDir, "src/main.ts");
  if (!graph.has(mainEntry)) {
    errors.push("src/main.ts: missing");
  } else {
    const reachable = new Set();
    const walkReachable = (file) => {
      if (reachable.has(file)) return;
      reachable.add(file);
      for (const target of graph.get(file) ?? []) walkReachable(target);
    };
    walkReachable(mainEntry);
    for (const file of graph.keys()) {
      if (!reachable.has(file)) errors.push(`${relative(file)}: orphan module (unreachable from src/main.ts)`);
    }
  }

  // Invariant 4: i18n en/zh key-set equality & zero unreferenced translation keys
  if (!i18nWords) {
    errors.push("src/i18n.ts: missing");
  } else {
    const enKeys = extractLocaleKeys(i18nWords, "en", errors);
    const zhKeys = extractLocaleKeys(i18nWords, "zh", errors);
    if (!enKeys || !zhKeys) {
      errors.push("src/i18n.ts: missing en or zh translation dictionary");
    } else {
      const enSet = new Set(enKeys);
      const zhSet = new Set(zhKeys);
      const isReferenced = (key) =>
        referencedI18nKeys.has(key) ||
        referencedI18nPatterns.some(({ prefix, suffix }) => key.startsWith(prefix) && key.endsWith(suffix));
      for (const k of enSet) {
        if (!zhSet.has(k)) errors.push(`src/i18n.ts: key "${k}" missing in zh`);
        if (!isReferenced(k)) errors.push(`src/i18n.ts: unreferenced translation key "${k}"`);
      }
      for (const k of zhSet) {
        if (!enSet.has(k)) errors.push(`src/i18n.ts: key "${k}" missing in en`);
      }
    }
  }

  return { ok: errors.length === 0, errors, fileCount: files.length, maxUiLines, maxCoreLines };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const res = checkArchitecture(root);
  if (!res.ok) {
    console.error(res.errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(
      `${res.fileCount} source files passed all 6 architecture invariants (UI/entry max ${res.maxUiLines}/420 lines; core/contract/adapter max ${res.maxCoreLines}/250 lines).`,
    );
  }
}
