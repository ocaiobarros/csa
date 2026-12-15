import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
    hmr: {
      overlay: false,
    },
  },
  plugins: [react()].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        // Separa dependências grandes em chunks próprios: melhora o cache (mudança
        // no app não invalida o vendor) e o tempo de carga inicial.
        manualChunks: {
          "react-vendor": ["react", "react-dom", "react-router-dom"],
          "pdf-vendor": ["jspdf", "jspdf-autotable"],
          "query-vendor": ["@tanstack/react-query"],
        },
      },
    },
  },
}));
