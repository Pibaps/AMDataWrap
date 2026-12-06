import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  base:
    process.env.VITE_BASE_PATH ||
    (process.env.VITE_STANDALONE === "true" ? "./" : "/"),
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          three: ["three", "gsap"],
          react: ["react", "react-dom", "zustand"],
          serverless: [
            "./src/serverless/analytics.ts",
            "./src/serverless/importers.ts",
            "./src/serverless/enrichment.ts",
          ],
        },
      },
    },
  },
  server: {
    host: "0.0.0.0",
    port: 5177,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/apis": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://127.0.0.1:8000",
        ws: true,
        changeOrigin: true,
      },
    },
  },
});
