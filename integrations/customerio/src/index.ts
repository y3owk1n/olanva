import type { Plugin } from "@fluxwren/plugin-kit";
import { customerio } from "./customerio.js";

// Customer.io: audiences, traits and chosen events. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [customerio] };
