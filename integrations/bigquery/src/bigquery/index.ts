import { z } from "zod";
import type { SendContext } from "@olanva/plugin-kit";
import { chunks, defineWarehouse, failure, readOnly, signJwt, type ColType } from "@olanva/plugin-kit/warehouse";

const API = "https://bigquery.googleapis.com/bigquery/v2";
const SCOPE = "https://www.googleapis.com/auth/bigquery";

const key = z.object({
  client_email: z.string(),
  private_key: z.string(),
  token_uri: z.url().default("https://oauth2.googleapis.com/token"),
});
const settings = z.object({
  project: z
    .string()
    .regex(/^[a-z][a-z0-9-]{4,29}$/, "A project id")
    .meta({ title: "Project" }),
  dataset: z
    .string()
    .regex(/^[A-Za-z0-9_]{1,1024}$/, "Letters, digits and _")
    .meta({ title: "Dataset", description: "Make it first, in the location you want." }),
  location: z
    .string()
    .min(2)
    .optional()
    .meta({ title: "Location", description: "Optional. The dataset's location, such as EU or asia-southeast1." }),
  serviceAccount: z
    .string()
    .refine((s) => {
      try {
        return key.safeParse(JSON.parse(s)).success;
      } catch {
        return false;
      }
    }, "The service account's JSON key, as downloaded")
    .meta({
      title: "Service account key",
      description:
        "JSON key of a service account with BigQuery Data Editor on the dataset and Job User on the project.",
    }),
});
type S = z.infer<typeof settings>;

const TYPE: Record<ColType, string> = { text: "STRING", number: "FLOAT64", boolean: "BOOL", timestamp: "TIMESTAMP" };
const BACK: Record<string, ColType> = Object.fromEntries(Object.entries(TYPE).map(([k, v]) => [v, k as ColType]));

// Access tokens by service account, until a minute before they expire.
const tokens = new Map<string, { token: string; until: number }>();
async function token(s: S, ctx: SendContext): Promise<string> {
  const k = key.parse(JSON.parse(s.serviceAccount));
  const now = ctx.now().getTime();
  const hit = tokens.get(k.client_email);
  if (hit && hit.until > now) return hit.token;
  const iat = Math.floor(now / 1000);
  const assertion = signJwt(
    { iss: k.client_email, scope: SCOPE, aud: k.token_uri, iat, exp: iat + 3600 },
    k.private_key,
  );
  const res = await ctx.fetch(k.token_uri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  if (!res.ok) throw await failure("Google sign-in", res);
  const b = (await res.json()) as { access_token: string; expires_in: number };
  tokens.set(k.client_email, { token: b.access_token, until: now + (b.expires_in - 60) * 1000 });
  return b.access_token;
}

type Param = { name: string; parameterType: unknown; parameterValue: unknown };
const str = (name: string, value: string): Param => ({
  name,
  parameterType: { type: "STRING" },
  parameterValue: { value },
});
const strs = (name: string, values: string[]): Param => ({
  name,
  parameterType: { type: "ARRAY", arrayType: { type: "STRING" } },
  parameterValue: { arrayValues: values.map((value) => ({ value })) },
});

// Runs one statement and waits for it. Rows come back as arrays of their values.
async function run(s: S, ctx: SendContext, query: string, params: Param[] = []): Promise<(string | null)[][]> {
  const headers = { authorization: `Bearer ${await token(s, ctx)}`, "content-type": "application/json" };
  const res = await ctx.fetch(`${API}/projects/${s.project}/queries`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      query,
      useLegacySql: false,
      parameterMode: "NAMED",
      queryParameters: params,
      timeoutMs: 60_000,
      ...(s.location && { location: s.location }),
    }),
  });
  if (!res.ok) throw await failure("BigQuery", res);
  let b = (await res.json()) as {
    jobComplete: boolean;
    jobReference: { jobId: string; location?: string };
    rows?: { f: { v: string | null }[] }[];
  };
  while (!b.jobComplete) {
    const u = new URL(`${API}/projects/${s.project}/queries/${b.jobReference.jobId}`);
    u.searchParams.set("timeoutMs", "60000");
    if (b.jobReference.location) u.searchParams.set("location", b.jobReference.location);
    const r = await ctx.fetch(u, { headers });
    if (!r.ok) throw await failure("BigQuery", r);
    b = { ...(await r.json()), jobReference: b.jobReference };
  }
  return (b.rows ?? []).map((r) => r.f.map((c) => c.v));
}

// B113: a read-only query's rows by column name, each page of them, as its schema types them.
type Field = { name: string; type: string };
async function select(s: S, ctx: SendContext, query: string): Promise<Record<string, unknown>[]> {
  const headers = { authorization: `Bearer ${await token(s, ctx)}`, "content-type": "application/json" };
  const res = await ctx.fetch(`${API}/projects/${s.project}/queries`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      query,
      useLegacySql: false,
      timeoutMs: 60_000,
      ...(s.location && { location: s.location }),
    }),
  });
  if (!res.ok) throw await failure("BigQuery", res);
  type Page = {
    jobComplete: boolean;
    jobReference: { jobId: string; location?: string };
    schema?: { fields: Field[] };
    rows?: { f: { v: string | null }[] }[];
    pageToken?: string;
  };
  let b = (await res.json()) as Page;
  const out: Record<string, unknown>[] = [];
  let fields: Field[] = b.schema?.fields ?? [];
  for (;;) {
    if (b.jobComplete) {
      fields = b.schema?.fields ?? fields;
      for (const r of b.rows ?? [])
        out.push(Object.fromEntries(fields.map((f, i) => [f.name, typed(f.type, r.f[i]?.v ?? null)])));
      if (!b.pageToken) return out;
    }
    const u = new URL(`${API}/projects/${s.project}/queries/${b.jobReference.jobId}`);
    u.searchParams.set("timeoutMs", "60000");
    if (b.jobComplete && b.pageToken) u.searchParams.set("pageToken", b.pageToken);
    if (b.jobReference.location) u.searchParams.set("location", b.jobReference.location);
    const r = await ctx.fetch(u, { headers });
    if (!r.ok) throw await failure("BigQuery", r);
    b = { ...((await r.json()) as Page), jobReference: b.jobReference };
  }
}
// BigQuery sends every value as text, and a timestamp as seconds.
function typed(type: string, v: string | null): unknown {
  if (v === null) return null;
  if (/^(INT64|INTEGER|FLOAT64|FLOAT|NUMERIC|BIGNUMERIC)$/.test(type)) return Number(v);
  if (/^(BOOL|BOOLEAN)$/.test(type)) return v === "true";
  if (type === "TIMESTAMP") return new Date(Number(v) * 1000).toISOString();
  return v;
}

const q = (name: string) => `\`${name.replaceAll("`", "")}\``;
const table = (s: S, t: string) => `\`${s.project}.${s.dataset}.${t}\``;
// A value of the row's JSON as its column's type.
const read = (c: string, t: ColType) => {
  const v = `JSON_VALUE(r, '$.${c}')`;
  return t === "text"
    ? v
    : t === "timestamp"
      ? `SAFE.PARSE_TIMESTAMP('%Y-%m-%dT%H:%M:%E3SZ', ${v})`
      : `SAFE_CAST(${v} AS ${TYPE[t]})`;
};

export const bigquery = defineWarehouse<S>({
  name: "bigquery",
  title: "BigQuery",
  settings,
  secrets: ["serviceAccount"],
  guide: [
    "Make the dataset first.",
    "IAM: a service account with BigQuery Data Editor on the dataset and BigQuery Job User on the project.",
    "Keys: add a JSON key and paste the file.",
  ],
  warehouse: {
    query: (sql, limit, s, ctx) => select(s, ctx, readOnly(sql, limit)),
    // Each run is a billed job, so a run every 10 minutes, within B104's 15 for profiles.
    everyMs: 10 * 60_000,
    async columns(s, ctx) {
      const out: Record<string, Record<string, string>> = {};
      for (const [t, c, ty] of await run(
        s,
        ctx,
        `SELECT table_name, column_name, data_type FROM \`${s.project}.${s.dataset}\`.INFORMATION_SCHEMA.COLUMNS`,
      ))
        (out[t!] ??= {})[c!] = BACK[ty!] ?? ty!;
      return out;
    },
    async create(t, cols, s, ctx) {
      const defs = Object.entries(cols).map(([c, ty]) => `${q(c)} ${TYPE[ty]}${c === "id" ? " NOT NULL" : ""}`);
      const part = cols["received_at"] === "timestamp" ? " PARTITION BY TIMESTAMP_TRUNC(received_at, DAY)" : "";
      await run(s, ctx, `CREATE TABLE IF NOT EXISTS ${table(s, t)} (${defs.join(", ")})${part}`);
    },
    async add(t, cols, s, ctx) {
      const defs = Object.entries(cols).map(([c, ty]) => `ADD COLUMN IF NOT EXISTS ${q(c)} ${TYPE[ty]}`);
      await run(s, ctx, `ALTER TABLE ${table(s, t)} ${defs.join(", ")}`);
    },
    async write(t, cols, rows, { upsert }, s, ctx) {
      const names = Object.keys(cols);
      const select = names.map((c) => `${read(c, cols[c] as ColType)} AS ${q(c)}`).join(", ");
      const update = names.filter((c) => c !== "id").map((c) => `${q(c)} = S.${q(c)}`);
      const matched = upsert && update.length ? ` WHEN MATCHED THEN UPDATE SET ${update.join(", ")}` : "";
      const sql = (near: string) =>
        `MERGE ${table(s, t)} T USING (SELECT ${select} FROM UNNEST(JSON_QUERY_ARRAY(@rows)) AS r) S ON T.id = S.id${near}${matched} WHEN NOT MATCHED THEN INSERT (${names.map(q).join(", ")}) VALUES (${names.map((c) => `S.${q(c)}`).join(", ")})`;
      // The rows go as text inside the request, so each quote in them takes two. BigQuery takes 10 MB in all.
      const size = (r: unknown) => Buffer.byteLength(JSON.stringify(JSON.stringify(r)));
      // It reads the whole id column to find each unless told which days to look in.
      const days = !upsert && cols["received_at"] === "timestamp";
      for (const part of chunks(rows, 10_000, 7_000_000, size)) {
        const oldest = days
          ? part.map((r) => String((r as Record<string, unknown>)["received_at"] ?? "")).sort()[0]
          : undefined;
        const near =
          oldest && !Number.isNaN(Date.parse(oldest))
            ? ` AND T.received_at >= TIMESTAMP '${new Date(Date.parse(oldest)).toISOString()}'`
            : "";
        await run(s, ctx, sql(near), [str("rows", JSON.stringify(part))]);
      }
    },
    async remove(t, col, values, s, ctx) {
      for (const part of chunks(values, 10_000))
        await run(s, ctx, `DELETE FROM ${table(s, t)} WHERE ${q(col)} IN UNNEST(@v)`, [strs("v", part)]);
    },
  },
});
