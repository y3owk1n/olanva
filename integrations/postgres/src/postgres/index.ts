import pg from "pg";
import { z } from "zod";
import type { SendContext } from "@olanva/plugin-kit";
import { defineWarehouse, readOnly, type ColType } from "@olanva/plugin-kit/warehouse";

const settings = z.object({
  url: z
    .string()
    .regex(/^postgres(ql)?:\/\//, "A postgres:// connection URL")
    .meta({ title: "Connection URL", description: "postgres://user:password@host:5432/database" }),
  schema: z
    .string()
    .regex(/^[a-z_][a-z0-9_]{0,62}$/, "Lowercase letters, digits and _")
    .default("olanva")
    .meta({ title: "Schema", description: "Made when missing." }),
});
type S = z.infer<typeof settings>;

const TYPE: Record<ColType, string> = {
  text: "text",
  number: "double precision",
  boolean: "boolean",
  timestamp: "timestamp with time zone",
};
const BACK: Record<string, ColType> = {
  text: "text",
  "double precision": "number",
  boolean: "boolean",
  "timestamp with time zone": "timestamp",
};

// One small pool per database, closed when idle.
const pools = new Map<string, pg.Pool>();
function pool(url: string, ctx: SendContext): pg.Pool {
  let p = pools.get(url);
  if (!p) {
    p = new pg.Pool({
      connectionString: url,
      max: 2,
      idleTimeoutMillis: 10_000,
      allowExitOnIdle: true,
      ...(ctx.socket && { stream: ctx.socket }),
    });
    p.on("error", () => pools.delete(url));
    pools.set(url, p);
  }
  return p;
}

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
const table = (s: S, t: string) => `${q(s.schema)}.${q(t)}`;
const run = async (s: S, ctx: SendContext, sql: string, params: unknown[] = []) =>
  (await pool(s.url, ctx).query(sql, params)).rows;

const NUMERIC = 1700;

// In a read-only transaction, one statement by the extended protocol, 60 seconds at most.
async function select(s: S, ctx: SendContext, sql: string): Promise<Record<string, unknown>[]> {
  const c = await pool(s.url, ctx).connect();
  try {
    await c.query("begin read only");
    await c.query("set local statement_timeout = 60000");
    // The extended protocol takes one statement only. pg reads queryMode, which its types lack.
    // numeric as a number, as other engines give it, rather than pg's text.
    const types = {
      getTypeParser: (oid: number, format?: string) =>
        oid === NUMERIC ? Number : pg.types.getTypeParser(oid, format as "text"),
    };
    const res = await c.query({ text: sql, queryMode: "extended", types } as pg.QueryConfig);
    await c.query("commit");
    return res.rows;
  } catch (err) {
    await c.query("rollback").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

export const postgres = defineWarehouse<S>({
  name: "postgres",
  title: "Postgres",
  settings,
  secrets: ["url"],
  guide: ["A user that can create tables in the schema, or create the schema."],
  warehouse: {
    query: (sql, limit, s, ctx) => select(s, ctx, readOnly(sql, limit)),
    async columns(s, ctx) {
      const rows = await run(
        s,
        ctx,
        "select table_name, column_name, data_type from information_schema.columns where table_schema = $1",
        [s.schema],
      );
      const out: Record<string, Record<string, string>> = {};
      for (const r of rows) (out[r.table_name] ??= {})[r.column_name] = BACK[r.data_type] ?? r.data_type;
      return out;
    },
    async create(t, cols, s, ctx) {
      const defs = Object.entries(cols).map(([c, ty]) => `${q(c)} ${TYPE[ty]}${c === "id" ? " primary key" : ""}`);
      await run(s, ctx, `create schema if not exists ${q(s.schema)}`);
      await run(s, ctx, `create table if not exists ${table(s, t)} (${defs.join(", ")})`);
    },
    async add(t, cols, s, ctx) {
      const defs = Object.entries(cols).map(([c, ty]) => `add column if not exists ${q(c)} ${TYPE[ty]}`);
      await run(s, ctx, `alter table ${table(s, t)} ${defs.join(", ")}`);
    },
    async write(t, cols, rows, { upsert }, s, ctx) {
      const names = Object.keys(cols).map(q).join(", ");
      const set = Object.keys(cols)
        .filter((c) => c !== "id")
        .map((c) => `${q(c)} = excluded.${q(c)}`);
      const conflict = upsert && set.length ? `do update set ${set.join(", ")}` : "do nothing";
      // json_populate_recordset casts each value to its column's type.
      await run(
        s,
        ctx,
        `insert into ${table(s, t)} (${names}) select ${names} from json_populate_recordset(null::${table(s, t)}, $1::json) on conflict (id) ${conflict}`,
        [JSON.stringify(rows)],
      );
    },
    async remove(t, col, values, s, ctx) {
      await run(s, ctx, `delete from ${table(s, t)} where ${q(col)} = any($1)`, [values]);
    },
  },
});
