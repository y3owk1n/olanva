import { defineConfig } from "tsdown";

// The browser part as one script the collector serves before the SDK core (D16). The kit goes
// inside, since the page has nothing else to import from.
const part = {
  outDir: "dist/browser",
  format: "iife" as const,
  platform: "browser" as const,
  minify: true,
  clean: false,
  deps: { alwaysBundle: [/^@olanva\//] },
};

export default defineConfig([
  { entry: { ga4: "src/ga4/part.ts" }, ...part },
  { entry: { "google-ads": "src/google-ads/part.ts" }, ...part },
]);
