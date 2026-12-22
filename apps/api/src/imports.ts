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
import { adTools, knownPeople } from "./offline.js";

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

const tally = (list: string[]) => list.reduce<Record<string, number>>((all, x) => ({ ...all, [x]: (all[x] ?? 0) + 1 }), {});

// Who the rows are about. One that names only an ad click nobody known made can't be placed.
async function matched(ws: Env["Variables"]["ws"], id: string, config: Parameters<typeof knownPeople>[2], rows: ReturnType<typeof read>["rows"], now: Date) {
  const ok = rows.filter((r) => !r.blocked);
  const known = await ws((tx) => knownPeople(tx, id, config, ok.map((r) => r.event!), now));
  ok.forEach((r, i) => {
    const e = r.event!;
    const named = e.anonymousId || e.userId || (e.traits ?? e.context?.["traits"]) || e.context?.["externalIds"];
    if (known[i]!.profile || named) return;
    r.issues.push({ message: "nobody who visited your site made this ad click" });
    r.blocked = true;
  });
  return known.filter((_, i) => !ok[i]!.blocked);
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
    const match = await matched(c.get("ws"), m.workspaceId, config, rows, deps.now());
    const events = rows.flatMap((r) => (r.blocked ? [] : [r.event!]));
    const times = events.flatMap((e) => (e.timestamp ? [e.timestamp] : [])).sort();
    return c.json({
      // B264: how many are about someone known, whose ads they clicked, and which ad tools would
      // refuse them as too old.
      match: { known: match.filter((k) => k.profile).length, clicked: match.filter((k) => k.clicks.length).length, clicks: tally(match.flatMap((k) => k.clicks)) },
      tools: adTools(deps, config, events, deps.now()),
      from: times[0] ?? null,
      to: times.at(-1) ?? null,
      value: events.reduce((n, e) => n + (typeof e.properties?.["value"] === "number" ? e.properties["value"] : 0), 0),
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
    await matched(c.get("ws"), m.workspaceId, config, rows, deps.now());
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
