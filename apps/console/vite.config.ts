import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development, FW_PUBLIC_URL is this server's origin and the api runs on FW_API_DEV (default :8081).
const api = process.env["FW_API_DEV"] ?? "http://localhost:8081";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { proxy: { "/api": { target: api, changeOrigin: false }, "/install": { target: api, changeOrigin: false } } },
});
