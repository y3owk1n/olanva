import type { Plugin } from "@fluxwren/plugin-kit";
import { postgres } from "./postgres/index.js";

// Postgres as a warehouse. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [postgres] };
