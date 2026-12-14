import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const engineDirectory = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  configFile: false,
  publicDir: false,
  build: {
    target: "es2020",
    minify: "esbuild",
    sourcemap: false,
    emptyOutDir: true,
    outDir: resolve(engineDirectory, "../app/src/main/assets/mls-engine"),
    lib: {
      entry: resolve(engineDirectory, "main.ts"),
      name: "SkyMlsEngineBundle",
      formats: ["iife"],
      fileName: () => "sky-mls-engine.js",
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
