import type { Plugin } from "@olanva/plugin-kit";
import { customerio } from "./customerio.js";

// Customer.io: audiences, traits and chosen events. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = { destinations: [customerio] };
