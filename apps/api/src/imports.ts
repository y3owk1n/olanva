import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { check } from "@fluxwren/config";
import { imports, newWriteKey, sources } from "@fluxwren/db";
import { connectorQueue } from "@fluxwren/ingest";
import { importSpec, parseCsv, rowEvent, type ImportSpec, type RowIssue } from "@fluxwren/sources";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { ApiError, need, type ApiDeps, type Env } from "./context.js";
import { published } from "./drafts.js";

const SHOWN = 100;
const MAX_ROWS = 100_000;
const CHUNK = 500;

const request = z.object({ csv: z.string().max(20_000_000), file: z.string().max(200).optional(), spec: importSpec });

// The file's rows as events, each with what stops it or what the plan says of it (D15).
function read(csv: string, spec: ImportSpec, plan: Parameters<typeof check>[0]) {
  const [header, ...rows] = parseCsv(csv);
  if (!header) throw new ApiError(400, "the file has no rows");
  if (rows.length > MAX_ROWS) throw new ApiError(400, `the file has ${rows.length} rows. Split it into files of at most ${MAX_ROWS}`);
  const unknown = Object.keys(spec.columns).filter((c) => !header.includes(c));
  if (unknown.length) throw new ApiError(400, `the file has no column named ${unknown.join(", ")}`);
  return {
    header,
    rows: rows.map((r, i) => {
      const out = rowEvent(header, r, spec);
      const verdict = out.event ? check(plan, { type: out.event.type, event: out.event.event, properties: out.event.properties } as never) : undefined;
      const planned: RowIssue[] = verdict?.violations.map((v) => ({ message: v.message })) ?? [];
      // A row is a file line, counting the header as line 1.
      return { line: i + 2, ...out, issues: [...out.issues, ...planned], blocked: !out.event || verdict?.action === "block" };
    }),
  };
}

// B188: map a CSV's columns, preview the first rows with their issues, then import on confirm.
export function importRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();

  w.post("/imports/preview", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(c.req.raw, request);
    const { config } = await c.get("ws")((tx) => published(tx, m.workspaceId));
    const { header, rows } = read(b.csv, b.spec, config.plan);
    return c.json({
      columns: header,
      total: rows.length,
      blocked: rows.filter((r) => r.blocked).length,
      rows: rows.slice(0, SHOWN).map((r) => ({ line: r.line, event: r.event ?? null, issues: r.issues })),
    });
  });

  w.post("/imports", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(c.req.raw, request.extend({ confirmed: z.literal(true, { error: "Preview the file and confirm before importing" }) }));
    const { config } = await c.get("ws")((tx) => published(tx, m.workspaceId));
    const { rows } = read(b.csv, b.spec, config.plan);
    const source = await c.get("ws")(async (tx) => {
      const [s] = await tx.select().from(sources).where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.name, b.spec.source)));
      if (s && s.module !== "csv") throw new ApiError(400, `the source ${s.name} is not a file import. Pick another name`);
      if (s) return s;
      const [made] = await tx.insert(sources).values({ workspaceId: m.workspaceId, name: b.spec.source, type: "connector", module: "csv", writeKey: newWriteKey(), origins: [] }).returning();
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "source.create", b.spec.source, { type: "connector", module: "csv" });
      return made!;
    });
    const queue = connectorQueue(deps.db, { now: deps.now });
    const ok = rows.filter((r) => !r.blocked);
    let invalid = 0;
    for (let i = 0; i < ok.length; i += CHUNK) {
      await queue(source, ok.slice(i, i + CHUNK).map((r) => r.event!), async (_tx, n) => void (invalid += n));
    }
    const skipped = rows.length - ok.length + invalid;
    await c.get("ws")(async (tx) => {
      await tx.insert(imports).values({ workspaceId: m.workspaceId, sourceId: source.id, actor: c.get("actor").email, file: b.file ?? null, spec: b.spec, rows: rows.length, imported: rows.length - skipped, skipped, createdAt: deps.now() });
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "import.run", b.spec.source, { file: b.file, rows: rows.length, skipped, basis: b.spec.basis ?? null });
    });
    return c.json({ imported: rows.length - skipped, skipped, problems: rows.filter((r) => r.blocked).slice(0, 20).map((r) => ({ line: r.line, issues: r.issues })) });
  });

  return w;
}
