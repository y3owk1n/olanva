import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development, OLANVA_PUBLIC_URL is this server's origin and the api runs on OLANVA_API_DEV (default :8081).
const api = process.env["OLANVA_API_DEV"] ?? "http://localhost:8081";
const { hostname: host, protocol } = new URL(process.env["OLANVA_PUBLIC_URL"] ?? "http://localhost:5173");

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The console allows no font written into a stylesheet (B296), so each stays a file.
  build: { assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined) },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    port: 5173,
    strictPort: true,
    // Reachable from another machine only when OLANVA_PUBLIC_URL names one, such as a tailnet name. With
    // https something in front answers for it, such as tailscale serve, so this stays on localhost.
    ...(host !== "localhost" && host !== "127.0.0.1" ? { ...(protocol === "http:" && { host: true }), allowedHosts: [host] } : {}),
    proxy: { "/api": { target: api, changeOrigin: false }, "/install": { target: api, changeOrigin: false } },
  },
});
