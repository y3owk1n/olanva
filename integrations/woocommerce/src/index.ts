import type { Plugin } from "@fluxwren/plugin-kit";
import { woocommerce } from "./woocommerce/index.js";

// WooCommerce orders and customers, by webhook. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { sources: [woocommerce] };
