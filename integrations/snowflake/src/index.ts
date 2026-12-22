import type { Plugin } from "@fluxwren/plugin-kit";
import { snowflake } from "./snowflake/index.js";

// Snowflake as a warehouse. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [snowflake] };
