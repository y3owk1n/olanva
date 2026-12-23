import { z } from "zod";
import type { SendContext } from "@olanva/plugin-kit";
import { chunks, defineWarehouse, failure, readOnly, type ColType } from "@olanva/plugin-kit/warehouse";

const settings = z.object({
  url: z.url().meta({ title: "URL", description: "The HTTP interface, such as https://abc.clickhouse.cloud:8443" }),
  database: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
    .default("default")
    .meta({ title: "Database" }),
  user: z.string().min(1).default("default").meta({ title: "User" }),
  password: z.string().default("").meta({ title: "Password" }),
});
type S = z.infer<typeof settings>;

const TYPE: Record<ColType, string> = {
  text: "Nullable(String)",
  number: "Nullable(Float64)",
  boolean: "Nullable(Bool)",
  timestamp: "Nullable(DateTime64(3, 'UTC'))",
};
const BACK: Record<string, ColType> = Object.fromEntries([
  ...Object.entries(TYPE).map(([k, v]) => [v, k]),
  ["String", "text"],
]);

const q = (name: string) => `\`${name.replaceAll("\\", "\\\\").replaceAll("`", "\\`")}\``;
// An Array(String) parameter value.
const list = (values: string[]) =>
  `[${values.map((v) => `'${v.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`).join(",")}]`;

async function run(
  s: S,
  ctx: SendContext,
  sql: string,
  opts: { params?: Record<string, string>; body?: string; settings?: Record<string, string> } = {},
): Promise<string> {
  const url = new URL(s.url);
  for (const [k, v] of Object.entries(opts.settings ?? {})) url.searchParams.set(k, v);
  url.searchParams.set("database", s.database);
  // Visible to the next read at once, which the lookup before an insert needs (B102).
  url.searchParams.set("async_insert", "0");
  url.searchParams.set("date_time_input_format", "best_effort");
  for (const [k, v] of Object.entries(opts.params ?? {})) url.searchParams.set(`param_${k}`, v);
  if (opts.body !== undefined) url.searchParams.set("query", sql);
  const res = await ctx.fetch(url, {
    method: "POST",
    headers: { "X-ClickHouse-User": s.user, "X-ClickHouse-Key": s.password },
    body: opts.body ?? sql,
    ...(ctx.signal && { signal: ctx.signal }),
  });
  if (!res.ok) throw await failure("ClickHouse", res);
  return res.text();
}
const json = async (s: S, ctx: SendContext, sql: string, params?: Record<string, string>) =>
  (JSON.parse(await run(s, ctx, `${sql} FORMAT JSON`, params ? { params } : {})) as { data: Record<string, string>[] })
    .data;

export const clickhouse = defineWarehouse<S>({
  name: "clickhouse",
  title: "ClickHouse",
  settings,
  secrets: ["password"],
  guide: ["A user that can create tables and insert, select and delete in the database."],
  warehouse: {
    // readonly=2 reads only and still takes this request's own settings.
    async query(sql, limit, s, ctx) {
      const out = await run(s, ctx, `${readOnly(sql, limit)} FORMAT JSON`, {
        settings: { readonly: "2", max_execution_time: "60" },
      });
      return (JSON.parse(out) as { data: Record<string, unknown>[] }).data;
    },
    async columns(s, ctx) {
      const out: Record<string, Record<string, string>> = {};
      for (const r of await json(s, ctx, "SELECT table, name, type FROM system.columns WHERE database = {db:String}", {
        db: s.database,
      }))
        (out[r["table"]!] ??= {})[r["name"]!] = BACK[r["type"]!] ?? r["type"]!;
      return out;
    },
    async create(t, cols, s, ctx) {
      const defs = Object.entries(cols).map(([c, ty]) => `${q(c)} ${c === "id" ? "String" : TYPE[ty]}`);
      // Rows with one id collapse on merge. Reads that must see each once use FINAL.
      await run(
        s,
        ctx,
        `CREATE TABLE IF NOT EXISTS ${q(t)} (${defs.join(", ")}) ENGINE = ReplacingMergeTree ORDER BY id`,
      );
    },
    async add(t, cols, s, ctx) {
      const defs = Object.entries(cols).map(([c, ty]) => `ADD COLUMN IF NOT EXISTS ${q(c)} ${TYPE[ty]}`);
      await run(s, ctx, `ALTER TABLE ${q(t)} ${defs.join(", ")}`);
    },
    async write(t, cols, rows, { upsert }, s, ctx) {
      for (const part of chunks(rows, 500)) {
        let fresh = part;
        // An id already there is skipped. One load per destination runs at a time (D34).
        if (!upsert) {
          const ids = part.map((r) => String(r["id"]));
          const have = new Set(
            (await json(s, ctx, `SELECT id FROM ${q(t)} WHERE id IN {ids:Array(String)}`, { ids: list(ids) })).map(
              (r) => r["id"],
            ),
          );
          fresh = part.filter((r) => !have.has(String(r["id"])));
        }
        if (!fresh.length) continue;
        const names = Object.keys(cols).map(q).join(", ");
        await run(s, ctx, `INSERT INTO ${q(t)} (${names}) FORMAT JSONEachRow`, {
          body: fresh.map((r) => JSON.stringify(r)).join("\n"),
        });
      }
    },
    async remove(t, col, values, s, ctx) {
      for (const part of chunks(values, 500))
        await run(s, ctx, `DELETE FROM ${q(t)} WHERE ${q(col)} IN {v:Array(String)}`, { params: { v: list(part) } });
    },
  },
});
