import esbuild from "esbuild";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const prod = process.argv[2] === "production";
const vaultPlugin = ".tools/vault/.obsidian/plugins/canvas-freeform";

const copyToVault = {
  name: "copy-to-vault",
  setup(build) {
    build.onEnd(() => {
      if (prod && !existsSync(".tools/vault")) return;
      try {
        mkdirSync(vaultPlugin, { recursive: true });
        for (const f of ["main.js", "manifest.json", "styles.css"]) copyFileSync(f, `${vaultPlugin}/${f}`);
      } catch {
        /* test vault is optional */
      }
    });
  },
};

const ctx = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*"],
  alias: {
    "@spatial-atlas/engine": resolve("src/spatial-engine/index.ts"),
  },
  format: "cjs",
  target: "es2020",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  outfile: "main.js",
  logLevel: "info",
  plugins: [copyToVault],
});

if (prod) {
  await ctx.rebuild();
  await ctx.dispose();
} else {
  await ctx.watch();
}
