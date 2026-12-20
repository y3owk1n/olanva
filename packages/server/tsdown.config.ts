import { defineConfig } from "tsdown";

// One ESM file with no runtime imports, so Node, Bun, Deno and Workers load it as is (B26).
export default defineConfig({
  entry: { index: "src/index.ts" },
  format: "esm",
  platform: "neutral",
  dts: true,
  deps: { alwaysBundle: [/^@fluxwren\//] },
});
