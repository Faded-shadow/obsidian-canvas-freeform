import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM architecture checker script
import { checkArchitecture } from "../scripts/check-architecture.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

function withFixture(files: Record<string, string>, fn: (dir: string) => void): void {
  const dir = mkdtempSync(path.join(os.tmpdir(), "cp-arch-gate-"));
  try {
    const base: Record<string, string> = {
      "src/i18n.ts": `const en = { hello: "Hello" };\nconst zh: typeof en = { hello: "你好" };\nexport type I18nKey = keyof typeof en;\nexport const t = (k: I18nKey) => en[k];\n`,
      "src/core/math.ts": `export const add = (a: number, b: number) => a + b;\n`,
      "src/plugin-contract.ts": `import { add } from "./core/math";\nexport const VER = add(1, 0);\n`,
      "src/controller.ts": `import { t } from "./i18n";\nimport { VER } from "./plugin-contract";\nexport const boot = () => \`\${t("hello")}:\${VER}\`;\n`,
      "src/main.ts": `import { boot } from "./controller";\nexport default boot();\n`,
      ...files,
    };
    for (const [rel, content] of Object.entries(base)) {
      const full = path.join(dir, rel);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, content, "utf8");
    }
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("Architecture gate (scripts/check-architecture.mjs)", () => {
  it("passes cleanly on the real Canvas Freeform repository", () => {
    const res = checkArchitecture(repoRoot);
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.maxUiLines).toBeLessThanOrEqual(420);
    expect(res.maxCoreLines).toBeLessThanOrEqual(250);
  });

  it("passes on a minimal valid multi-layer fixture including I18nKey lookup tables and template prefixes", () => {
    withFixture(
      {
        "src/i18n.ts": [
          `const en = { hello: "Hello", "feel-calm": "Calm", curve: "Curved" };`,
          `const zh: typeof en = { hello: "你好", "feel-calm": "平稳", curve: "曲线" };`,
          `export type I18nKey = keyof typeof en;`,
          `export const t = (k: I18nKey) => en[k];`,
        ].join("\n"),
        "src/ui/panel.ts": [
          `import { t, type I18nKey } from "../i18n";`,
          `const STYLES: Record<string, I18nKey> = { raw: "curve" };`,
          `export const renderPanel = (p: "calm") => t(\`feel-\${p}\`) + t(STYLES.raw);`,
        ].join("\n"),
        "src/controller.ts": `import { t } from "./i18n";\nimport { VER } from "./plugin-contract";\nimport { renderPanel } from "./ui/panel";\nexport const boot = () => \`\${t("hello")}:\${VER}:\${renderPanel("calm")}\`;\n`,
      },
      (dir) => {
        const res = checkArchitecture(dir);
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
      },
    );
  });

  it("rejects dependency cycles", () => {
    withFixture(
      {
        "src/core/a.ts": `import { b } from "./b";\nexport const a = () => b;\n`,
        "src/core/b.ts": `import { a } from "./a";\nexport const b = () => a;\n`,
        "src/plugin-contract.ts": `import { a } from "./core/a";\nexport const VER = a();\n`,
      },
      (dir) => {
        const res = checkArchitecture(dir);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e: string) => e.startsWith("cycle:"))).toBe(true);
      },
    );
  });

  it("rejects upward layer violations and DOM/Obsidian leakage (including globalThis.window & requestAnimationFrame) in core/", () => {
    withFixture(
      {
        "src/core/math.ts": `import { Notice } from "obsidian";\nexport const add = (a: number, b: number) => { globalThis.window.alert(Notice); requestAnimationFrame(() => {}); return a + b; };\n`,
        "src/ui/widget.ts": `import { boot } from "../controller";\nexport const w = () => boot();\n`,
        "src/main.ts": `import { w } from "./ui/widget";\nexport default w();\n`,
      },
      (dir) => {
        const res = checkArchitecture(dir);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e: string) => e.includes('DOM global "window" is forbidden in core'))).toBe(true);
        expect(res.errors.some((e: string) => e.includes('DOM global "requestAnimationFrame" is forbidden in core'))).toBe(true);
        expect(res.errors.some((e: string) => e.includes('layer "core" cannot import external "obsidian"'))).toBe(true);
        expect(res.errors.some((e: string) => e.includes("layer violation (ui -> controller"))).toBe(true);
      },
    );
  });

  it("rejects both one-statement (`export ... from`) and two-statement (`import ...; export { ... }`) pass-through barrels plus orphan modules", () => {
    withFixture(
      {
        "src/core/barrel1.ts": `export { add } from "./math";\n`,
        "src/core/barrel2.ts": `import { add } from "./math";\nexport { add };\n`,
        "src/core/orphan.ts": `export const unused = 42;\n`,
        "src/plugin-contract.ts": `import { add as a1 } from "./core/barrel1";\nimport { add as a2 } from "./core/barrel2";\nexport const VER = a1(1, a2(1, 2));\n`,
      },
      (dir) => {
        const res = checkArchitecture(dir);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e: string) => e.includes("src/core/barrel1.ts") && e.includes("re-export barrel"))).toBe(true);
        expect(res.errors.some((e: string) => e.includes("src/core/barrel2.ts") && e.includes("pass-through barrel module"))).toBe(true);
        expect(res.errors.some((e: string) => e.includes("src/core/orphan.ts: orphan module"))).toBe(true);
      },
    );
  });

  it("rejects en/zh key mismatches and dead i18n keys even when identical non-t() strings exist in DOM code", () => {
    withFixture(
      {
        "src/i18n.ts": [
          `const en = { hello: "Hello", select: "Box select", onlyEn: "Only" };`,
          `const zh = { hello: "你好", select: "框选", onlyZh: "仅中文" };`,
          `export type I18nKey = keyof typeof en;`,
          `export const t = (k: I18nKey) => en[k];`,
        ].join("\n"),
        // Unrelated non-t() `"select"` string literal MUST NOT mask dead i18n key `select`!
        "src/controller.ts": `import { t } from "./i18n";\nimport { VER } from "./plugin-contract";\nconst domTag = "select";\nexport const boot = () => \`\${domTag}:\${t("hello")}:\${VER}\`;\n`,
      },
      (dir) => {
        const res = checkArchitecture(dir);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e: string) => e.includes('unreferenced translation key "select"'))).toBe(true);
        expect(res.errors.some((e: string) => e.includes('key "onlyEn" missing in zh'))).toBe(true);
        expect(res.errors.some((e: string) => e.includes('key "onlyZh" missing in en'))).toBe(true);
      },
    );
  });

  it("rejects hardcoded CJK string and template literals outside src/i18n.ts while allowing CJK comments", () => {
    withFixture(
      {
        "src/ui/view.ts": [
          `// 中文注释是允许的`,
          `export const plain = "硬编码按钮";`,
          `export const tpl = (n: number) => \`已生成 \${n} 张\`;`,
        ].join("\n"),
        "src/main.ts": `import { boot } from "./controller";\nimport { plain, tpl } from "./ui/view";\nexport default [boot(), plain, tpl(1)];\n`,
      },
      (dir) => {
        const res = checkArchitecture(dir);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e: string) => e.includes("src/ui/view.ts:2: hardcoded CJK string literal"))).toBe(true);
        expect(res.errors.some((e: string) => e.includes("src/ui/view.ts:3: hardcoded CJK template literal"))).toBe(true);
        expect(res.errors.some((e: string) => e.includes("src/ui/view.ts:1:"))).toBe(false);
      },
    );
  });

  it("enforces tiered line limits (<= 250 core/adapter, <= 420 ui/controller/main)", () => {
    const bigCore = Array.from({ length: 251 }, (_, i) => `export const c${i} = ${i};`).join("\n");
    const bigUi = [`import { c0 } from "../core/math";`, ...Array.from({ length: 420 }, (_, i) => `export const u${i} = c0 + ${i};`)].join("\n");
    withFixture(
      {
        "src/core/math.ts": bigCore,
        "src/plugin-contract.ts": `import { c0 } from "./core/math";\nexport const VER = c0;\n`,
        "src/ui/big.ts": bigUi,
        "src/main.ts": `import { boot } from "./controller";\nimport { u0 } from "./ui/big";\nexport default [boot(), u0];\n`,
      },
      (dir) => {
        const res = checkArchitecture(dir);
        expect(res.ok).toBe(false);
        expect(res.errors).toContain("src/core/math.ts: 251 lines (limit 250)");
        expect(res.errors).toContain("src/ui/big.ts: 421 lines (limit 420)");
      },
    );
  });

  it("verifies styles.css contains no orphaned selectors and enforces >=44px non-overlapping touch geometry", () => {
    const css = readFileSync(path.join(repoRoot, "styles.css"), "utf8").replace(/\r\n/g, "\n");
    for (const orphan of [".cp-ext-atlas-btn", ".cp-summary-footer", ".cp-swatches", ".cp-touch"]) {
      expect(css).not.toContain(orphan);
    }
    expect(css).toContain(".cp-resize::before {\n  inset: -15px;\n}");
    expect(css).not.toMatch(/\.cp-summary-overlay\s*\{[^}]*overflow:\s*hidden/);
    expect(css).not.toMatch(/\.cp-summary-overlay\s*\{[^}]*contain:[^;]*paint/);
  });
});
