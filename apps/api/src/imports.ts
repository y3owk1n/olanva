import type { ImportDone, ImportPreview } from "@olanva/api-types";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { check } from "@olanva/config";
import { imports, newWriteKey, sources, type Tx } from "@olanva/db";
import { reportingCurrency } from "@olanva/insights";
import { connectorQueue } from "@olanva/intake";
import { commaOf, importSpec, parseCsv, readingOf, rowEvent, type ImportSpec, type RowIssue } from "@olanva/files";
import type { SourceEvent } from "@olanva/plugin-kit";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { answer, ApiError, need, type ApiDeps, type Env } from "./context.js";
import { published } from "./published.js";
import { adTools, knownPeople } from "./offline.js";

const SHOWN = 100;
const MAX_ROWS = 100_000;
const CHUNK = 500;

const request = z.object({ csv: z.string().max(20_000_000), file: z.string().max(200).optional(), spec: importSpec });

// The file's rows as events, each with what stops it or what the plan says of it (D15).
function read(csv: string, spec: ImportSpec, plan: Parameters<typeof check>[0]) {
  const [names, ...rows] = parseCsv(csv, commaOf(csv));
  const header = names?.map((c) => c.trim());
  if (!header) throw new ApiError(400, "the file has no rows");
  if (rows.length > MAX_ROWS)
    throw new ApiError(400, `the file has ${rows.length} rows. Split it into files of at most ${MAX_ROWS}`);
  const unknown = Object.keys(spec.columns).filter((c) => !header.includes(c));
  if (unknown.length) throw new ApiError(400, `the file has no column named ${unknown.join(", ")}`);
  const reading = readingOf(header, rows, spec.columns, spec.dates);
  return {
    header,
    ask: reading.ask ?? null,
    rows: rows.map((r, i) => {
      const out = rowEvent(header, r, spec, reading);
      const verdict = out.event
        ? check(plan, { type: out.event.type, event: out.event.event, properties: out.event.properties } as never)
        : undefined;
      const planned: RowIssue[] = verdict?.violations.map((v) => ({ message: v.message })) ?? [];
      // A row is a file line, counting the header as line 1.
      return {
        line: i + 2,
        ...out,
        issues: [...out.issues, ...planned],
        blocked: !out.event || verdict?.action === "block",
      };
    }),
  };
}

// What the rows are worth together in what the workspace reports in, and the currencies among them
// nobody has a rate for (D39).
async function worthOf(tx: Tx, ws: string, events: SourceEvent[], now: Date) {
  const { currency } = await reportingCurrency(tx, ws);
  const sums = new Map<string, { currency: string | null; day: string; amount: number }>();
  for (const e of events) {
    const amount = e.properties?.["value"];
    if (typeof amount !== "number") continue;
    const own = (e.properties?.["currency"] as string | undefined) ?? currency;
    const day = (e.timestamp ?? now.toISOString()).slice(0, 10);
    const x =
      sums.get(`${own} ${day}`) ?? sums.set(`${own} ${day}`, { currency: own, day, amount: 0 }).get(`${own} ${day}`)!;
    x.amount += amount;
  }
  const rows = (
    await tx.execute<{ currency: string; value: number | null }>(
      sql`select x.currency, sum(ol_convert(${ws}, x.amount, x.currency, ${currency ?? null}::text, x.day))::float8 as value from jsonb_to_recordset(${JSON.stringify([...sums.values()])}::jsonb) as x(currency text, day date, amount numeric) group by x.currency, ol_convert(${ws}, 1, x.currency, ${currency ?? null}::text, x.day) is null`,
    )
  ).rows;
  return {
    value: rows.reduce((n, r) => n + (r.value ?? 0), 0),
    currency: currency ?? (rows.length === 1 ? rows[0]!.currency : null),
    unrated: [...new Set(rows.filter((r) => r.value === null).map((r) => r.currency))],
  };
}

const tally = (list: string[]) =>
  list.reduce<Record<string, number>>((all, x) => ({ ...all, [x]: (all[x] ?? 0) + 1 }), {});

// Who the rows are about. One that names only an ad click nobody known made can't be placed. A local phone
// number is read in the country the file's source has, as it is once it goes in (B45).
async function matched(
  ws: Env["Variables"]["ws"],
  id: string,
  config: Parameters<typeof knownPeople>[2],
  rows: ReturnType<typeof read>["rows"],
  now: Date,
  source: string,
) {
  const ok = rows.filter((r) => !r.blocked);
  const known = await ws(async (tx) => {
    const [from] = await tx
      .select({ country: sources.country })
      .from(sources)
      .where(and(eq(sources.workspaceId, id), eq(sources.name, source)));
    return knownPeople(
      tx,
      id,
      config,
      ok.map((r) => r.event!),
      now,
      from?.country ?? undefined,
    );
  });
  ok.forEach((r, i) => {
    const e = r.event!;
    const named = e.anonymousId || e.userId || (e.traits ?? e.context?.["traits"]) || e.context?.["externalIds"];
    // A refund's person is its order's (B269).
    if (known[i]!.profile || named || e.event === "Order Refunded") return;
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
    const { header, rows, ask } = read(b.csv, b.spec, config.plan);
    const match = await matched(c.get("ws"), m.workspaceId, config, rows, deps.now(), b.spec.source);
    const events = rows.flatMap((r) => (r.blocked ? [] : [r.event!]));
    const times = events.flatMap((e) => (e.timestamp ? [e.timestamp] : [])).sort();
    return c.json(
      answer<ImportPreview>({
        // B264: how many are about someone known, whose ads they clicked, and which ad tools would
        // refuse them as too old.
        match: {
          known: match.filter((k) => k.profile).length,
          clicked: match.filter((k) => k.clicks.length).length,
          clicks: tally(match.flatMap((k) => k.clicks)),
        },
        tools: adTools(deps, config, events, deps.now(), b.spec.source),
        from: times[0] ?? null,
        to: times.at(-1) ?? null,
        ...(await c.get("ws")((tx) => worthOf(tx, m.workspaceId, events, deps.now()))),
        columns: header,
        // A date that reads two ways, for a person to settle before it goes in (B270).
        ask,
        total: rows.length,
        blocked: rows.filter((r) => r.blocked).length,
        rows: rows.slice(0, SHOWN).map((r) => ({ line: r.line, event: r.event ?? null, issues: r.issues })),
      }),
    );
  });

  w.post("/imports", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(
      c.req.raw,
      request.extend({ confirmed: z.literal(true, { error: "Preview the file and confirm before importing" }) }),
    );
    const { config } = await c.get("ws")((tx) => published(tx, m.workspaceId));
    const { rows, ask } = read(b.csv, b.spec, config.plan);
    if (ask) throw new ApiError(400, `${ask} could be two days. Say whether the day or the month comes first`);
    await matched(c.get("ws"), m.workspaceId, config, rows, deps.now(), b.spec.source);
    const source = await c.get("ws")(async (tx) => {
      const [s] = await tx
        .select()
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.name, b.spec.source)));
      if (s && s.module !== "csv")
        throw new ApiError(400, `the source ${s.name} is not a file import. Pick another name`);
      if (s) return s;
      const [made] = await tx
        .insert(sources)
        .values({
          workspaceId: m.workspaceId,
          name: b.spec.source,
          type: "connector",
          module: "csv",
          writeKey: newWriteKey(),
          origins: [],
        })
        .returning();
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "source.create", b.spec.source, {
        type: "connector",
        module: "csv",
      });
      return made!;
    });
    const queue = connectorQueue(deps.db, { now: deps.now });
    const ok = rows.filter((r) => !r.blocked);
    let skipped = rows.length - ok.length;
    // Written down first and counted as it goes, so one cut off partway says how far it got.
    const id = await c.get("ws")(async (tx) => {
      const [made] = await tx
        .insert(imports)
        .values({
          workspaceId: m.workspaceId,
          sourceId: source.id,
          actor: c.get("actor").email,
          file: b.file ?? null,
          spec: b.spec,
          rows: rows.length,
          imported: 0,
          skipped,
          createdAt: deps.now(),
        })
        .returning({ id: imports.id });
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "import.run", b.spec.source, {
        file: b.file,
        rows: rows.length,
        skipped,
        basis: b.spec.basis ?? null,
      });
      return made!.id;
    });
    let invalid = 0;
    for (let i = 0; i < ok.length; i += CHUNK) {
      const part = ok.slice(i, i + CHUNK);
      let bad = 0;
      await queue(
        source,
        part.map((r) => r.event!),
        async (tx, n) => {
          bad = n;
          await tx
            .update(imports)
            .set({ imported: sql`${imports.imported} + ${part.length - n}`, skipped: sql`${imports.skipped} + ${n}` })
            .where(and(eq(imports.workspaceId, m.workspaceId), eq(imports.id, id)));
        },
      );
      invalid += bad;
    }
    skipped += invalid;
    return c.json(
      answer<ImportDone>({
        imported: rows.length - skipped,
        skipped,
        problems: rows
          .filter((r) => r.blocked)
          .slice(0, 20)
          .map((r) => ({ line: r.line, issues: r.issues })),
      }),
    );
  });

  return w;
}
