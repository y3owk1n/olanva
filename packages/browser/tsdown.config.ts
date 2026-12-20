import { defineConfig } from "tsdown";

export default defineConfig([
  { entry: { index: "src/index.ts" }, format: "esm", platform: "browser", dts: true },
  { entry: { sdk: "src/sdk.ts" }, format: "iife", platform: "browser", minify: true },
  { entry: { tagger: "src/tagger.ts" }, format: "iife", platform: "browser", minify: true },
]);
