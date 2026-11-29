import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  define: { "process.env": {}, global: "globalThis" },
  resolve: { alias: { buffer: "buffer/" } },
  optimizeDeps: { include: ["buffer"] },
  // две страницы: vault (index.html) и RPC-дашборд (dashboard.html, силлабус неделя 10)
  build: { rollupOptions: { input: { main: "index.html", dashboard: "dashboard.html" } } },
});
