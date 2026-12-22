import type { Plugin } from "@fluxwren/plugin-kit";
import { stripe } from "./stripe/index.js";

// Stripe payments and subscriptions, by webhook. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { sources: [stripe] };
