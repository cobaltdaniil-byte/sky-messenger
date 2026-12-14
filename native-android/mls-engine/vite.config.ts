import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  configFile: false,
  publicDir: false,
  build: {
    target: "es2020",
    minify: "esbuild",
    sourcemap: false,
    emptyOutDir: true,
    outDir: resolve(__dirname, "../app/src/main/assets/mls-engine"),
    lib: {
      entry: resolve(__dirname, "main.ts"),
      name: "SkyMlsEngine",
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
