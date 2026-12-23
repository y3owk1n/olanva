import { and, asc, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { decryptSecrets } from "@olanva/config";
import { adCosts, connections, events, inWorkspace, sources, type Db, type Tx } from "@olanva/db";
import { connectors } from "@olanva/catalogue";
import type { SourceEvent } from "@olanva/plugin-kit";

// How long a code someone passed on still finds their visit (B346).
export const CODE_DAYS = 90;

// The events that carry a code, as each page source that hands them out is set to track.
export async function codeEvents(tx: Tx, ws: string): Promise<string[]> {
  const rows = await tx
    .select({ module: sources.module, settings: sources.settings })
    .from(sources)
    .where(and(eq(sources.workspaceId, ws), isNull(sources.removedAt)));
  return [
    ...new Set(
      rows.flatMap((s) => {
        const module = connectors[s.module ?? ""];
        const event = module?.kind === "page" && module.codes ? (s.settings as { event?: unknown }).event : undefined;
        return typeof event === "string" ? [event] : [];
      }),
    ),
  ];
}

export type Tap = typeof events.$inferSelect;
export async function tapOf(tx: Tx, ws: string, code: string, now: Date): Promise<Tap | undefined> {
  const names = await codeEvents(tx, ws);
  if (!names.length) return undefined;
  const [tap] = await tx
    .select()
    .from(events)
    .where(
      and(
        eq(events.workspaceId, ws),
        inArray(events.name, names),
        gte(events.receivedAt, new Date(now.getTime() - CODE_DAYS * 86_400_000)),
        sql`${events.body}->'properties'->>'code' = ${code}`,
      ),
    )
    .orderBy(asc(events.id))
    .limit(1);
  return tap;
}

// B346, B354: an event with a code is the visitor's who was given it, on the page they were given it, so
// ad tools match it as they would the visit. Someone who allowed no id told the business who they are and
// not that they may be followed, so theirs is left as it came. A tap that counts as this very event
// already is told once.
export async function fromCodes(db: Db, ws: string, list: SourceEvent[], now: Date): Promise<SourceEvent[]> {
  const codes = [...new Set(list.flatMap((e) => (e.code ? [e.code] : [])))];
  if (!codes.length) return list;
  const taps = await inWorkspace(db, ws, async (tx) => {
    const out = new Map<string, Tap>();
    for (const c of codes) {
      const t = await tapOf(tx, ws, c, now);
      if (t) out.set(c, t);
    }
    return out;
  });
  return list.flatMap((e): SourceEvent[] => {
    if (!e.code) return [e];
    const { code, consent: _, ...rest } = e;
    const tap = taps.get(code);
    if (!tap) return [rest];
    if (e.type === "track" && tap.name === e.event) return [];
    if (tap.ephemeral) return [rest];
    const ctx = (tap.body as { context?: { page?: unknown; userAgent?: unknown } }).context;
    return [
      {
        ...rest,
        ...(tap.anonymousId && { anonymousId: tap.anonymousId }),
        ...(tap.userId && !rest.userId && { userId: tap.userId }),
        context: {
          ...rest.context,
          ...(ctx?.page !== undefined && { page: ctx.page }),
          ...(ctx?.userAgent !== undefined && { userAgent: ctx.userAgent }),
        },
      },
    ];
  });
}

// What an ad's campaign was, so one busy ad is asked about once.
const known = new Map<string, { id: string; name: string } | null>();
const SOON = 3_000;

// B355: the campaign of each event's ad, asked of the platform whose costs are connected. One that
// can't be told in a moment goes without, as the vendor is waiting for an answer.
export async function withCampaigns(
  db: Db,
  ws: string,
  list: SourceEvent[],
  opts: { secretKey?: Buffer | undefined; fetch: typeof fetch; now: Date },
): Promise<SourceEvent[]> {
  const out: SourceEvent[] = [];
  for (const e of list) {
    const { ad, ...rest } = e;
    if (!ad) {
      out.push(rest);
      continue;
    }
    if (ad.campaign) {
      const [cost] = await inWorkspace(db, ws, (tx) =>
        tx
          .select({ name: adCosts.campaign })
          .from(adCosts)
          .where(
            and(eq(adCosts.workspaceId, ws), eq(adCosts.platform, ad.platform), eq(adCosts.campaignId, ad.campaign!)),
          )
          .orderBy(desc(adCosts.day))
          .limit(1),
      );
      out.push({
        ...rest,
        context: {
          ...rest.context,
          campaign: {
            ...(rest.context?.["campaign"] as object | undefined),
            id: ad.campaign,
            ...(cost && { name: cost.name }),
          },
        },
      });
      continue;
    }
    if (!ad.id) {
      out.push(rest);
      continue;
    }
    const key = `${ws}\n${ad.platform}\n${ad.id}`;
    let found = known.get(key);
    if (found === undefined) {
      const asked = await ask(db, ws, { platform: ad.platform, id: ad.id }, opts).catch(() => undefined);
      found = asked ?? null;
      if (known.size > 5_000) known.clear();
      // A platform that couldn't be asked just now is asked again next time.
      if (asked) known.set(key, asked);
    }
    const campaign = (rest.context?.["campaign"] ?? {}) as Record<string, unknown>;
    out.push(
      found
        ? { ...rest, context: { ...rest.context, campaign: { ...campaign, name: found.name, id: found.id } } }
        : rest,
    );
  }
  return out;
}

async function ask(
  db: Db,
  ws: string,
  ad: { platform: string; id: string },
  opts: { secretKey?: Buffer | undefined; fetch: typeof fetch; now: Date },
) {
  if (!opts.secretKey) return undefined;
  const rows = await inWorkspace(db, ws, (tx) =>
    tx
      .select({ module: sources.module, settings: sources.settings, secrets: connections.secrets })
      .from(sources)
      .innerJoin(
        connections,
        and(
          eq(connections.workspaceId, sources.workspaceId),
          eq(connections.name, sources.connection),
          isNull(connections.deletedAt),
        ),
      )
      .where(and(eq(sources.workspaceId, ws), isNull(sources.removedAt), isNull(sources.pausedAt))),
  );
  for (const r of rows) {
    const module = connectors[r.module ?? ""];
    if (module?.kind !== "costs" || module.platform !== ad.platform || !module.campaignOf) continue;
    const soon: typeof fetch = (url, init) => opts.fetch(url, { ...init, signal: AbortSignal.timeout(SOON) });
    const found = await module
      .campaignOf(ad.id, {
        settings: module.settings.parse(r.settings),
        secrets: decryptSecrets(opts.secretKey, r.secrets),
        now: opts.now,
        fetch: soon,
      })
      .catch(() => undefined);
    if (found) return found;
  }
  return undefined;
}
