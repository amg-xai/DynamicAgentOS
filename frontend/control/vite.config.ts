import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const API_PATHS = [
  "/route", "/roles", "/missions", "/approvals", "/actions", "/artifacts",
  "/workflows", "/standing-missions", "/integrations", "/preferences",
  "/notifications", "/reminders", "/autonomy", "/health", "/status",
];

// Served by the AgentOS backend at /app/control/ (same origin as the API).
export default defineConfig({
  base: "/app/control/",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    outDir: "../dist/control",
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
    // The page CSP forbids inline styles/scripts; keep assets as files.
    assetsInlineLimit: 0,
  },
  server: {
    // `npm run dev`: proxy API calls to a running AgentOS (default port 8001).
    proxy: Object.fromEntries(
      API_PATHS.map((p) => [p, process.env.AGENTOS_API ?? "http://127.0.0.1:8001"]),
    ),
  },
});
