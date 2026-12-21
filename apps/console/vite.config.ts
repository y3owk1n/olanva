import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development, FW_PUBLIC_URL is this server's origin and the api runs on FW_API_DEV (default :8081).
const api = process.env["FW_API_DEV"] ?? "http://localhost:8081";
const host = new URL(process.env["FW_PUBLIC_URL"] ?? "http://localhost:5173").hostname;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    port: 5173,
    strictPort: true,
    // Reachable from another machine only when FW_PUBLIC_URL names one, such as a tailnet name.
    ...(host !== "localhost" && host !== "127.0.0.1" ? { host: true, allowedHosts: [host] } : {}),
    proxy: { "/api": { target: api, changeOrigin: false }, "/install": { target: api, changeOrigin: false } },
  },
});
