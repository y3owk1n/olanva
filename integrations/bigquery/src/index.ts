import type { Plugin } from "@olanva/plugin-kit";
import { bigquery } from "./bigquery/index.js";

// BigQuery as a warehouse. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = { destinations: [bigquery] };
