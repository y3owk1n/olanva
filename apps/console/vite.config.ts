import { readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompress } from "node:zlib";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// In development, OLANVA_PUBLIC_URL is this server's origin and the api runs on OLANVA_API_DEV (default :8081).
const api = process.env["OLANVA_API_DEV"] ?? "http://localhost:8081";
const { hostname: host, protocol } = new URL(process.env["OLANVA_PUBLIC_URL"] ?? "http://localhost:5173");

const assets = fileURLToPath(new URL("./dist/assets/", import.meta.url));
// The scripts and styles of this build. Each has a smaller copy beside it, made once, for a browser that takes it.
let packable: string[] = [];
const files: Plugin = {
  name: "files",
  apply: "build",
  // A file is named by what is in it, so one that is there already is left alone. A browser asking as
  // it was written again would get half of it, and keeps what it gets for a year.
  generateBundle: {
    order: "post",
    async handler(_, bundle) {
      const have = new Set(await readdir(assets).catch(() => []));
      const now = new Date();
      packable = Object.keys(bundle).filter((f) => /^assets\/.*\.(js|css)$/.test(f));
      for (const f of Object.keys(bundle)) {
        const name = f.replace(/^assets\//, "");
        if (name === f || !have.has(name)) continue;
        await utimes(assets + name, now, now);
        delete bundle[f];
      }
    },
  },
  async closeBundle() {
    const have = new Set(await readdir(assets).catch(() => []));
    await Promise.all(
      packable.map(async (f) => {
        const name = f.replace(/^assets\//, "");
        const small = `${name}.br`;
        if (have.has(small)) return utimes(assets + small, new Date(), new Date());
        await writeFile(`${assets}${small}.new`, await promisify(brotliCompress)(await readFile(assets + name)));
        await rename(`${assets}${small}.new`, assets + small);
      }),
    );
    const old = Date.now() - 2 * 86_400_000;
    for (const f of await readdir(assets).catch(() => []))
      if ((await stat(assets + f)).mtimeMs < old) await rm(assets + f);
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), files],
  // The console allows no font written into a stylesheet (B296), so each stays a file.
  // A build leaves the files of the ones before it for two days, so a tab that is open goes on finding
  // its own (B313).
  build: {
    emptyOutDir: false,
    // Named by hash alone. An ad blocker stops a file called ad-costs or tracking, and that page with it.
    rolldownOptions: {
      output: {
        entryFileNames: "assets/[hash].js",
        chunkFileNames: "assets/[hash].js",
        assetFileNames: "assets/[hash][extname]",
      },
    },
    assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined),
  },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    port: 5173,
    strictPort: true,
    // Reachable from another machine only when OLANVA_PUBLIC_URL names one, such as a tailnet name. With
    // https something in front answers for it, such as tailscale serve, so this stays on localhost.
    ...(host !== "localhost" && host !== "127.0.0.1"
      ? { ...(protocol === "http:" && { host: true }), allowedHosts: [host] }
      : {}),
    proxy: { "/api": { target: api, changeOrigin: false }, "/install": { target: api, changeOrigin: false } },
  },
});
