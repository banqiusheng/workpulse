import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  plugins: [
    react(),
    cloudflare({
      viteEnvironment: { name: "worker" },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react-dom")) return "react-dom";
          if (id.includes("node_modules/react")) return "react";
          if (id.includes("node_modules/lucide-react")) return "icons";
          if (id.includes("node_modules/qrcode")) return "qrcode";
          if (
            id.includes("src/pages/ProjectsPage") ||
            id.includes("src/components/PersonGanttBoard")
          ) {
            return "page-gantt";
          }
          if (
            id.includes("src/pages/GrowthPortraitsPage") ||
            id.includes("src/pages/MeetingsHubPage")
          ) {
            return "page-growth-meetings";
          }
          if (
            id.includes("src/pages/AdminDashboard") ||
            id.includes("src/pages/TeamAndSettings")
          ) {
            return "page-admin";
          }
        },
      },
    },
  },
  environments: {
    worker: {
      build: {
        sourcemap: true,
        minify: true,
      },
    },
  },
});
