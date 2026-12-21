import pg from "pg";
import { z } from "zod";
import { defineWarehouse, type ColType } from "../index.js";

const settings = z.object({
  url: z.string().regex(/^postgres(ql)?:\/\//, "A postgres:// connection URL").meta({ title: "Connection URL", description: "postgres://user:password@host:5432/database" }),
  schema: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/, "Lowercase letters, digits and _").default("fluxwren").meta({ title: "Schema", description: "Made when missing." }),
});
type S = z.infer<typeof settings>;

const TYPE: Record<ColType, string> = { text: "text", number: "double precision", boolean: "boolean", timestamp: "timestamp with time zone" };
const BACK: Record<string, ColType> = { text: "text", "double precision": "number", boolean: "boolean", "timestamp with time zone": "timestamp" };

// One small pool per database, closed when idle.
const pools = new Map<string, pg.Pool>();
function pool(url: string): pg.Pool {
  let p = pools.get(url);
  if (!p) {
    p = new pg.Pool({ connectionString: url, max: 2, idleTimeoutMillis: 10_000, allowExitOnIdle: true });
    p.on("error", () => pools.delete(url));
    pools.set(url, p);
  }
  return p;
}

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
const table = (s: S, t: string) => `${q(s.schema)}.${q(t)}`;
const run = async (s: S, sql: string, params: unknown[] = []) => (await pool(s.url).query(sql, params)).rows;

export const postgres = defineWarehouse<S>({
  name: "postgres",
  title: "Postgres",
  settings,
  secrets: ["url"],
  guide: ["A user that can create tables in the schema, or create the schema."],
  warehouse: {
    async columns(s) {
      const rows = await run(s, "select table_name, column_name, data_type from information_schema.columns where table_schema = $1", [s.schema]);
      const out: Record<string, Record<string, string>> = {};
      for (const r of rows) (out[r.table_name] ??= {})[r.column_name] = BACK[r.data_type] ?? r.data_type;
      return out;
    },
    async create(t, cols, s) {
      const defs = Object.entries(cols).map(([c, ty]) => `${q(c)} ${TYPE[ty]}${c === "id" ? " primary key" : ""}`);
      await run(s, `create schema if not exists ${q(s.schema)}`);
      await run(s, `create table if not exists ${table(s, t)} (${defs.join(", ")})`);
    },
    async add(t, cols, s) {
      const defs = Object.entries(cols).map(([c, ty]) => `add column if not exists ${q(c)} ${TYPE[ty]}`);
      await run(s, `alter table ${table(s, t)} ${defs.join(", ")}`);
    },
    async write(t, cols, rows, { upsert }, s) {
      const names = Object.keys(cols).map(q).join(", ");
      const set = Object.keys(cols).filter((c) => c !== "id").map((c) => `${q(c)} = excluded.${q(c)}`);
      const conflict = upsert && set.length ? `do update set ${set.join(", ")}` : "do nothing";
      // json_populate_recordset casts each value to its column's type.
      await run(s, `insert into ${table(s, t)} (${names}) select ${names} from json_populate_recordset(null::${table(s, t)}, $1::json) on conflict (id) ${conflict}`, [JSON.stringify(rows)]);
    },
    async remove(t, col, values, s) {
      await run(s, `delete from ${table(s, t)} where ${q(col)} = any($1)`, [values]);
    },
  },
});
