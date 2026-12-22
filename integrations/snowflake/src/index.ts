import type { Plugin } from "@olanva/plugin-kit";
import { snowflake } from "./snowflake/index.js";

// Snowflake as a warehouse. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = { destinations: [snowflake] };
