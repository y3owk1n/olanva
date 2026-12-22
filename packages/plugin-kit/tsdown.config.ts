import { defineConfig } from "tsdown";

// One self-contained package, so a plugin needs nothing else from this repo. The workspace code
// it builds on goes inside, types included.
export default defineConfig({
  entry: ["src/index.ts", "src/browser.ts", "src/engagement.ts", "src/warehouse.ts", "src/standard.ts", "src/ids.ts"],
  format: "esm",
  platform: "node",
  dts: true,
  sourcemap: true,
  deps: { alwaysBundle: [/^@fluxwren\//], dts: { alwaysBundle: [/^@fluxwren\//] } },
});
