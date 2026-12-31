import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@spatial-atlas/engine": resolve("src/spatial-engine/index.ts"),
    },
  },
});
