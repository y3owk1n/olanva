import type { Plugin } from "@olanva/plugin-kit";
import { clickhouse } from "./clickhouse/index.js";

// ClickHouse as a warehouse. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = { destinations: [clickhouse] };
