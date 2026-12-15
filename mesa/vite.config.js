import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
export default defineConfig({
  plugins: [react()],
  base: "/mesa/",
  build: { outDir: "dist", assetsDir: "assets", sourcemap: false,
    rollupOptions: { input: { index: resolve(__dirname, "index.html"), painel: resolve(__dirname, "painel.html") } } },
});
