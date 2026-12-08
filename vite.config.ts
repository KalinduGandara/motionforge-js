import { defineConfig } from "vite";
import path from "node:path";

export default defineConfig({
  root: path.resolve(__dirname, "src/preview"),
  publicDir: path.resolve(__dirname, "assets"),
  server: {
    port: 5179,
    strictPort: false,
  },
  resolve: {
    alias: {
      "@mf": path.resolve(__dirname, "src"),
    },
  },
  optimizeDeps: {
    exclude: ["skia-canvas", "node-web-audio-api"],
  },
});
