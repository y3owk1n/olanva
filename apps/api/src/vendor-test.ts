import { fromProfile } from "@olanva/people";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { configSchema, decryptSecrets, payloadFor } from "@olanva/config";
import { connections, drafts, events, sources, type Tx } from "@olanva/db";
import { uuidv7 } from "@olanva/ids";
import { audit } from "./audit.js";
import { ApiError, type Actor, type ApiDeps } from "./context.js";
import { published } from "./drafts.js";

export const testSchema = z.object({
  // Events to send again. Without them, the five most recent the destination takes.
  eventIds: z.array(z.string().min(1).max(100)).max(20).optional(),
  // The code from the vendor's test events screen, for Meta and TikTok.
  code: z.string().trim().min(1).max(100).optional(),
});

// A destination as the draft has it, with its connection's secrets, ready to send with.
async function draftDestination(deps: ApiDeps, tx: Tx, ws: string, name: string) {
  const [row] = await tx.select().from(drafts).where(eq(drafts.workspaceId, ws));
  const config = row ? configSchema.parse(row.body) : (await published(tx, ws)).config;
  const dest = config.destinations[name];
  if (!dest) throw new ApiError(404, `no destination ${name}`);
  const module = deps.catalogue[dest.module];
  if (!module?.server) throw new ApiError(400, `no destination module ${dest.module}`);
  let secrets: Record<string, string> = {};
  if (dest.connection) {
    const [conn] = await tx
      .select()
      .from(connections)
      .where(
        and(eq(connections.workspaceId, ws), eq(connections.name, dest.connection), isNull(connections.deletedAt)),
      );
    if (!conn) throw new ApiError(400, `connection ${dest.connection} is missing`);
    secrets = decryptSecrets(deps.secretKey, conn.secrets);
  }
  const parsed = module.settings.safeParse({ ...dest.settings, ...secrets });
  if (!parsed.success)
    throw new ApiError(
      400,
      `${name} settings are incomplete`,
      parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  return { dest, module, settings: parsed.data as unknown };
}

const sendContext = (deps: ApiDeps) => ({
  fetch: deps.fetch ?? fetch,
  now: deps.now,
  signal: AbortSignal.timeout(30_000),
});

// The credentials checked against the vendor, as the console does right after connecting (D19).
export async function vendorCheck(deps: ApiDeps, tx: Tx, ws: string, name: string) {
  const { module, settings } = await draftDestination(deps, tx, ws, name);
  if (!module.check)
    return {
      ok: null,
      message: module.testMode
        ? `${module.title} cannot check credentials on their own. Send a test to check them.`
        : `${module.title} cannot check credentials.`,
    };
  return module.check(settings, sendContext(deps));
}

// B127: chosen events through the destination's vendor test facility, as the draft has it.
// B137: each under a new event id, so no test takes a real event's dedup slot.
export async function vendorTest(
  deps: ApiDeps,
  tx: Tx,
  ws: string,
  actor: Actor,
  name: string,
  req: z.infer<typeof testSchema>,
) {
  const { dest, module, settings } = await draftDestination(deps, tx, ws, name);
  if (!module.testMode) throw new ApiError(400, `${module.title} has no test facility, so test is not available`);
  if (module.testMode === "test_event_code" && !req.code)
    throw new ApiError(400, `copy the test code from ${module.title}'s test events screen`, [
      { path: "code", message: "required" },
    ]);

  const recent = tx
    .select({
      eventId: events.eventId,
      body: events.body,
      receivedAt: events.receivedAt,
      profileId: events.profileId,
      country: sources.country,
      currency: sources.currency,
    })
    .from(events)
    .innerJoin(sources, eq(sources.id, events.sourceId));
  const rows = req.eventIds?.length
    ? await recent.where(and(eq(events.workspaceId, ws), inArray(events.eventId, req.eventIds)))
    : await recent.where(eq(events.workspaceId, ws)).orderBy(desc(events.receivedAt)).limit(200);
  const now = deps.now();
  const sends: { from: string; event: string; eventId: string; payload: unknown }[] = [];
  const skipped: { from: string; event: string; reason: string }[] = [];
  for (const e of rows) {
    // What the marketer knows the event by: its name, or its type for page and identify.
    const b = e.body as { event?: string; type?: string; name?: string };
    const kind = (b.type ?? "event").replace(/^./, (c) => c.toUpperCase());
    const event = b.event ?? (b.type === "page" && b.name ? `Page ${b.name}` : kind);
    if (sends.length >= (req.eventIds?.length ? 20 : 5)) break;
    const eventId = uuidv7();
    // With what the worker adds from the person, so a test shows what will be sent (B185).
    const full = await fromProfile(tx, module, {
      workspaceId: ws,
      profileId: e.profileId,
      body: e.body as never,
      receivedAt: e.receivedAt,
    });
    const body = { ...(full as Record<string, unknown>), messageId: eventId };
    const p = await payloadFor(module, dest, body as never, settings, {
      receivedAt: now,
      country: e.country,
      currency: e.currency,
    });
    if ("skip" in p) skipped.push({ from: e.eventId, event, reason: p.skip });
    else if (p.issues.length)
      skipped.push({ from: e.eventId, event, reason: p.issues.map((i) => `${i.field}: ${i.message}`).join("; ") });
    else sends.push({ from: e.eventId, event, eventId, payload: p.payload });
  }
  if (sends.length === 0)
    throw new ApiError(
      400,
      "no event to test with. Send one through a source first",
      skipped.map((s) => ({ path: s.from, message: s.reason })),
    );

  const results = await module.server!.send(
    sends.map((s) => s.payload),
    settings,
    { ...sendContext(deps), test: req.code ? { code: req.code } : {} },
  );
  const out = sends.map((s, i) => {
    const r = results[i] ?? { ok: false as const, retryable: false, error: { message: "no answer" } };
    return {
      from: s.from,
      event: s.event,
      eventId: s.eventId,
      payload: s.payload,
      ok: r.ok,
      ...(r.ok ? { response: r.response ?? null } : { error: r.error }),
    };
  });
  const ok = out.every((r) => r.ok);
  await audit(tx, ws, actor, now, "destination.test", name, { ok, events: out.length, mode: module.testMode });
  return { ok, results: out, skipped };
}
