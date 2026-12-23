import { connectors } from "@olanva/catalogue";
import { type Db, type Tx, events, inWorkspace, sources } from "@olanva/db";
import type { SourceEvent } from "@olanva/plugin-kit";
import { and, asc, eq, gte, inArray, isNull, sql } from "drizzle-orm";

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
