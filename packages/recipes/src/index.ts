import { readFileSync } from "node:fs";

// The own-origin proxy recipes in files/, checked as files/README.md says (D4).
export const PLATFORMS = {
  nextjs: { title: "Next.js", file: "next.config.ts" },
  vercel: { title: "Vercel", file: "vercel.json" },
  netlify: { title: "Netlify", file: "_redirects" },
  cloudflare: { title: "Cloudflare Workers", file: "cloudflare-worker.ts" },
  nginx: { title: "nginx", file: "nginx.conf" },
  caddy: { title: "Caddy", file: "Caddyfile" },
} as const;

export type Platform = keyof typeof PLATFORMS;

const PLACEHOLDER = "https://collector.internal";

// The recipe with the collector's address filled in, when it is known.
export function recipe(platform: Platform, collectorUrl?: string): string {
  const text = readFileSync(new URL(`../files/${PLATFORMS[platform].file}`, import.meta.url), "utf8");
  return collectorUrl ? text.replaceAll(PLACEHOLDER, collectorUrl.replace(/\/$/, "")) : text;
}

// The tag a site pastes. Calls before the SDK loads wait with their time.
export function snippet(writeKey: string, path = "/_e"): string {
  return `<script>
window.olanva=window.olanva||[];["track","page","identify","group","consent","reset","plugin"].forEach(function(m){olanva[m]=olanva[m]||function(){olanva.push([new Date().toISOString(),m].concat([].slice.call(arguments)))}});
</script>
<script async src="${path}/v1/sdk.js?k=${encodeURIComponent(writeKey)}"></script>`;
}

// Guesses the platform from the site's response headers.
export function detectPlatform(h: Headers): Platform | undefined {
  const server = (h.get("server") ?? "").toLowerCase();
  if (/next\.js/i.test(h.get("x-powered-by") ?? "")) return "nextjs";
  if (h.has("x-vercel-id") || server === "vercel") return "vercel";
  if (h.has("x-nf-request-id") || server.includes("netlify")) return "netlify";
  if (h.has("cf-ray") || server === "cloudflare") return "cloudflare";
  if (server.includes("caddy")) return "caddy";
  if (server.includes("nginx")) return "nginx";
  return undefined;
}
