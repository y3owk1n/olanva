import { defineConfig } from "tsdown";

// The script the collector serves before the SDK core (D60), with the kit inside, since the page has
// nothing else to import from.
export default defineConfig({
  entry: { "hubspot-forms": "src/hubspot-forms/part.ts" },
  outDir: "dist/browser",
  format: "iife",
  platform: "browser",
  minify: true,
  clean: false,
  deps: { alwaysBundle: [/^@olanva\//] },
});
