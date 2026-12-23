import { defineConfig } from "tsdown";

// One self-contained package, so a plugin needs nothing else from this repo. The workspace code
// it builds on goes inside, types included.
export default defineConfig({
  entry: [
    "src/index.ts",
    "src/browser.ts",
    "src/engagement.ts",
    "src/warehouse.ts",
    "src/standard.ts",
    "src/ids.ts",
    "src/tool-file.ts",
    "src/permissions.ts",
  ],
  format: "esm",
  platform: "node",
  dts: true,
  // Never emptied first: a build while pnpm dev runs would pull the kit from under what uses it.
  clean: false,
  sourcemap: true,
  deps: { alwaysBundle: [/^@olanva\//], dts: { alwaysBundle: [/^@olanva\//] } },
});
