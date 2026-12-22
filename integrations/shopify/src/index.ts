import type { Plugin } from "@fluxwren/plugin-kit";
import { shopify } from "./shopify/index.js";

// Shopify orders and customers, by webhook. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { sources: [shopify] };
