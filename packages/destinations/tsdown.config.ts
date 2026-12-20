import { defineConfig } from "tsdown";

// Each module's browser part as one script the collector serves before the SDK core (D16).
const parts = ["posthog", "mixpanel", "meta", "tiktok", "ga4", "google-ads"];

export default defineConfig(
  parts.map((name) => ({
    entry: { [name]: `src/${name}/part.ts` },
    outDir: "dist/browser",
    format: "iife" as const,
    platform: "browser" as const,
    minify: true,
    clean: false,
    // Shared workspace code goes into each part, since the page has nothing else to import from.
    deps: { alwaysBundle: [/^@fluxwren\//] },
  })),
);
