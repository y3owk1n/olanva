import { z } from "zod";
import type { SendContext } from "@fluxwren/plugin-kit";
import { chunks, defineWarehouse, failure, keyFingerprint, readOnly, signJwt, type ColType } from "@fluxwren/plugin-kit/warehouse";

const settings = z.object({
  account: z.string().regex(/^[A-Za-z0-9._-]+$/).meta({ title: "Account", description: "The account identifier, such as myorg-myaccount." }),
  user: z.string().min(1).meta({ title: "User" }),
  database: z.string().min(1).meta({ title: "Database", description: "As Snowflake stores it, usually uppercase." }),
  schema: z.string().min(1).default("FLUXWREN").meta({ title: "Schema" }),
  warehouse: z.string().min(1).meta({ title: "Warehouse", description: "The compute warehouse that runs the loads." }),
  role: z.string().min(1).optional().meta({ title: "Role", description: "Optional. The user's default role otherwise." }),
  privateKey: z.string().includes("PRIVATE KEY").optional().meta({ title: "Private key", description: "PEM of the key pair whose public key is set on the user." }),
  token: z.string().min(1).optional().meta({ title: "Programmatic access token", description: "Instead of a key pair." }),
});
type S = z.infer<typeof settings>;

const TYPE: Record<ColType, string> = { text: "VARCHAR", number: "FLOAT", boolean: "BOOLEAN", timestamp: "TIMESTAMP_TZ" };
const BACK: Record<string, ColType> = { TEXT: "text", FLOAT: "number", BOOLEAN: "boolean", TIMESTAMP_TZ: "timestamp" };

function auth(s: S, ctx: SendContext): Record<string, string> {
  if (!s.privateKey && !s.token) throw new Error("Snowflake: add a private key or a programmatic access token to the connection");
  if (!s.privateKey) return { authorization: `Bearer ${s.token}`, "x-snowflake-authorization-token-type": "PROGRAMMATIC_ACCESS_TOKEN" };
  // The account as the key pair docs write it: uppercase, before any region part.
  const who = `${s.account.split(".")[0]!.toUpperCase()}.${s.user.toUpperCase()}`;
  const iat = Math.floor(ctx.now().getTime() / 1000);
  const jwt = signJwt({ iss: `${who}.${keyFingerprint(s.privateKey)}`, sub: who, iat, exp: iat + 3540 }, s.privateKey);
  return { authorization: `Bearer ${jwt}`, "x-snowflake-authorization-token-type": "KEYPAIR_JWT" };
}

// Runs one statement and waits for it. Rows come back as arrays of strings.
async function run(s: S, ctx: SendContext, statement: string, bindings: string[] = []): Promise<(string | null)[][]> {
  const base = `https://${s.account.toLowerCase()}.snowflakecomputing.com`;
  const headers = { ...auth(s, ctx), "content-type": "application/json", accept: "application/json", "user-agent": "fluxwren/1" };
  const body = {
    statement,
    timeout: 300,
    database: s.database,
    schema: s.schema,
    warehouse: s.warehouse,
    ...(s.role && { role: s.role }),
    ...(bindings.length && { bindings: Object.fromEntries(bindings.map((value, i) => [String(i + 1), { type: "TEXT", value }])) }),
  };
  let res = await ctx.fetch(`${base}/api/v2/statements`, { method: "POST", headers, body: JSON.stringify(body) });
  while (res.status === 202) {
    const { statementStatusUrl } = (await res.json()) as { statementStatusUrl: string };
    await new Promise((r) => setTimeout(r, 500));
    res = await ctx.fetch(`${base}${statementStatusUrl}`, { headers });
  }
  if (!res.ok) throw await failure("Snowflake", res);
  return ((await res.json()) as { data?: (string | null)[][] }).data ?? [];
}

// B113: a read-only query's rows by column name, each partition of them. One statement a request
// is Snowflake's default.
async function select(s: S, ctx: SendContext, statement: string): Promise<Record<string, unknown>[]> {
  const base = `https://${s.account.toLowerCase()}.snowflakecomputing.com`;
  const headers = { ...auth(s, ctx), "content-type": "application/json", accept: "application/json", "user-agent": "fluxwren/1" };
  let res = await ctx.fetch(`${base}/api/v2/statements`, {
    method: "POST",
    headers,
    body: JSON.stringify({ statement, timeout: 60, database: s.database, schema: s.schema, warehouse: s.warehouse, ...(s.role && { role: s.role }) }),
  });
  while (res.status === 202) {
    const { statementStatusUrl } = (await res.json()) as { statementStatusUrl: string };
    await new Promise((r) => setTimeout(r, 500));
    res = await ctx.fetch(`${base}${statementStatusUrl}`, { headers });
  }
  if (!res.ok) throw await failure("Snowflake", res);
  type Result = { statementHandle: string; data?: (string | null)[][]; resultSetMetaData?: { rowType: { name: string; type: string }[]; partitionInfo?: unknown[] } };
  const first = (await res.json()) as Result;
  const cols = first.resultSetMetaData?.rowType ?? [];
  const rows = [...(first.data ?? [])];
  for (let p = 1; p < (first.resultSetMetaData?.partitionInfo?.length ?? 1); p++) {
    const r = await ctx.fetch(`${base}/api/v2/statements/${first.statementHandle}?partition=${p}`, { headers });
    if (!r.ok) throw await failure("Snowflake", r);
    rows.push(...(((await r.json()) as Result).data ?? []));
  }
  return rows.map((r) => Object.fromEntries(cols.map((c, i) => [c.name.toLowerCase(), typed(c.type, r[i] ?? null)])));
}
// Snowflake sends every value as text, and a timestamp as seconds since the epoch.
function typed(type: string, v: string | null): unknown {
  if (v === null) return null;
  if (type === "fixed" || type === "real") return Number(v);
  if (type === "boolean") return v === "true" || v === "1";
  if (type.startsWith("timestamp") || type === "date") return new Date(Number.parseFloat(v) * (type === "date" ? 86_400_000 : 1000)).toISOString();
  return v;
}

// Quoted and uppercase, so plain queries name the columns without quotes.
const q = (name: string) => `"${name.toUpperCase().replaceAll('"', '""')}"`;
// A value of the row's JSON as its column's type.
const read = (c: string, t: ColType) => (t === "timestamp" ? `TRY_TO_TIMESTAMP_TZ(value:"${c}"::VARCHAR)` : `value:"${c}"::${TYPE[t]}`);

export const snowflake = defineWarehouse<S>({
  name: "snowflake",
  title: "Snowflake",
  settings,
  secrets: ["privateKey", "token"],
  guide: ["A user with a key pair, or a programmatic access token, and a role that can create tables in the schema.", "Make the schema first."],
  warehouse: {
    query: (sql, limit, s, ctx) => select(s, ctx, readOnly(sql, limit)),
    // Each run is a billed job, so a run every 10 minutes, within B104's 15 for profiles.
    everyMs: 10 * 60_000,
    async columns(s, ctx) {
      const out: Record<string, Record<string, string>> = {};
      for (const [t, c, ty] of await run(s, ctx, "SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ?", [s.schema])) (out[t!.toLowerCase()] ??= {})[c!.toLowerCase()] = BACK[ty!] ?? ty!;
      return out;
    },
    async create(t, cols, s, ctx) {
      const defs = Object.entries(cols).map(([c, ty]) => `${q(c)} ${TYPE[ty]}${c === "id" ? " NOT NULL" : ""}`);
      await run(s, ctx, `CREATE TABLE IF NOT EXISTS ${q(t)} (${defs.join(", ")})`);
    },
    async add(t, cols, s, ctx) {
      for (const [c, ty] of Object.entries(cols)) await run(s, ctx, `ALTER TABLE ${q(t)} ADD COLUMN IF NOT EXISTS ${q(c)} ${TYPE[ty]}`);
    },
    async write(t, cols, rows, { upsert }, s, ctx) {
      const names = Object.keys(cols);
      const select = names.map((c) => `${read(c, cols[c] as ColType)} AS ${q(c)}`).join(", ");
      const update = names.filter((c) => c !== "id").map((c) => `${q(c)} = S.${q(c)}`);
      const matched = upsert && update.length ? ` WHEN MATCHED THEN UPDATE SET ${update.join(", ")}` : "";
      const sql = `MERGE INTO ${q(t)} T USING (SELECT ${select} FROM TABLE(FLATTEN(INPUT => PARSE_JSON(?)))) S ON T."ID" = S."ID"${matched} WHEN NOT MATCHED THEN INSERT (${names.map(q).join(", ")}) VALUES (${names.map((c) => `S.${q(c)}`).join(", ")})`;
      for (const part of chunks(rows, 10_000, 8_000_000)) await run(s, ctx, sql, [JSON.stringify(part)]);
    },
    async remove(t, col, values, s, ctx) {
      for (const part of chunks(values, 10_000)) await run(s, ctx, `DELETE FROM ${q(t)} WHERE ${q(col)} IN (SELECT value::VARCHAR FROM TABLE(FLATTEN(INPUT => PARSE_JSON(?))))`, [JSON.stringify(part)]);
    },
  },
});
