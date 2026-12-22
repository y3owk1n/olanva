import type { Plugin } from "@fluxwren/plugin-kit";
import { meta, fixtures as metaFixtures } from "./meta/index.js";
import { metaAudiences } from "./meta-audiences.js";

// Meta: the Conversions API and Pixel, and custom audiences. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [meta, metaAudiences], fixtures: { "meta": metaFixtures } };
