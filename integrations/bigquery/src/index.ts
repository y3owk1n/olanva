import type { Plugin } from "@fluxwren/plugin-kit";
import { bigquery } from "./bigquery/index.js";

// BigQuery as a warehouse. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [bigquery] };
