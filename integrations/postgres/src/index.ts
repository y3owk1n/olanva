import type { Plugin } from "@olanva/plugin-kit";
import { postgres } from "./postgres/index.js";

// Postgres as a warehouse. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = { destinations: [postgres] };
