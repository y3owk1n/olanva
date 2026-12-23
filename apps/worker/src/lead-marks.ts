import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { siteOf } from "@olanva/config";
import { asSystem, events, identifiers, leadMarks, profiles, sources, withdrawnEvents, type Db } from "@olanva/db";
import { MARKED, markEvent, PASSING } from "@olanva/insights";
import { connectorQueue } from "@olanva/ingest";
import type { SourceEvent } from "@olanva/plugin-kit";

const MOST = 100;
// B339: tells of the leads someone marked, once they had time to change their mind. It goes the way a
// CRM's events do, so Performance, consent and the ad tools treat it as they would one. Returns how
// many it told of.
export async function sendMarks(deps: { db: Db; now: () => Date }): Promise<number> {
  const due = await asSystem(deps.db, (tx) =>
    tx.select().from(leadMarks).where(lte(leadMarks.sendAt, deps.now())).limit(MOST),
  );
  const queue = connectorQueue(deps.db, { now: deps.now });
  for (const m of due) {
    const mine = and(
      eq(leadMarks.workspaceId, m.workspaceId),
      eq(leadMarks.eventId, m.eventId),
      eq(leadMarks.at, m.at),
    );
    // It counts here, and as they allowed nothing, no tool that needs a yes gets it.
    const passing = m.person.startsWith(PASSING);
    const [source, who, site] = await asSystem(deps.db, async (tx) => {
      const [s] = await tx
        .select()
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.name, MARKED)));
      const [lead] = await tx
        .select({ url: sql<string | null>`${events.body}->'context'->'page'->>'url'` })
        .from(events)
        .where(and(eq(events.workspaceId, m.workspaceId), eq(events.eventId, m.eventId)))
        .orderBy(events.id)
        .limit(1);
      const uuid = /^[0-9a-f-]{36}$/.test(m.person);
      const [p] = uuid
        ? await tx
            .select()
            .from(profiles)
            .where(and(eq(profiles.workspaceId, m.workspaceId), eq(profiles.id, m.person)))
        : [];
      const ids = p
        ? await tx
            .select()
            .from(identifiers)
            .where(
              and(
                eq(identifiers.workspaceId, m.workspaceId),
                eq(identifiers.profileId, p.mergedInto ?? p.id),
                inArray(identifiers.type, ["user_id", "email", "phone", "anonymous_id"]),
              ),
            )
        : m.person.length > (passing ? PASSING.length : 0)
          ? [{ type: "anonymous_id", value: passing ? m.person.slice(PASSING.length) : m.person }]
          : [];
      return [s, new Map(ids.map((i) => [i.type, i.value])), siteOf(lead?.url)] as const;
    });
    const settle = (sent: string | null) =>
      asSystem(deps.db, (tx) =>
        tx
          .update(leadMarks)
          .set({ sendAt: null, ...(sent && { sent }) })
          .where(mine),
      );
    // Erased since, so there is nobody to tell of.
    if (!source || !who.size) {
      await settle(null);
      continue;
    }
    const about = {
      ...(who.has("user_id") && { userId: who.get("user_id")! }),
      ...(who.has("anonymous_id") && { anonymousId: who.get("anonymous_id")! }),
    };
    const traits = {
      ...(who.has("email") && { email: who.get("email")! }),
      ...(who.has("phone") && { phone: who.get("phone")! }),
    };
    const timestamp = m.at.toISOString();
    const list: SourceEvent[] = passing
      ? []
      : [
          {
            type: "identify",
            dedupKey: `lead-status:${m.eventId}:${timestamp}`,
            timestamp,
            ...about,
            traits: { ...traits, lead_status: m.status },
          },
        ];
    const told =
      !m.sent && (m.status === "good" || m.status === "won")
        ? markEvent(m.workspaceId, source.id, m.eventId, m)
        : undefined;
    if (told)
      list.push({
        type: "track",
        event: told.event,
        dedupKey: told.dedupKey,
        timestamp,
        ...about,
        context: { traits, ...(site && { site }), ...(passing && { ephemeral: true }) },
        properties: { lead_id: m.eventId, ...(m.value !== null && { value: m.value, currency: m.currency }) },
      });
    // Told of and settled together, so a stop between the two never tells twice or not at all.
    await queue(source, list, async (tx) => {
      const [kept] = await tx
        .update(leadMarks)
        .set({ sendAt: null, ...(told && { sent: told.id }) })
        .where(mine)
        .returning({ id: leadMarks.eventId });
      // Marked as something else in this very moment. What this tells of doesn't count here.
      if (!kept && told)
        await tx.insert(withdrawnEvents).values({ workspaceId: m.workspaceId, eventId: told.id }).onConflictDoNothing();
    });
  }
  return due.length;
}
