import { check, identifiersOf, identityRules, personalPaths } from "@olanva/config";
import { type Tx, idHash } from "@olanva/db";
import { cleanEvent } from "@olanva/ids";
import { type Event, newEventId } from "@olanva/spec";
import { type Intake, type Source, published } from "./published.js";
import type { Ready } from "./writer.js";

// Segment's limit for one event.
export const MAX_EVENT_BYTES = 32 * 1024;

// A zero character, or half of a character that takes two, as JSON.stringify writes them.
const BROKEN = /\\u(0000|d[89a-f])/i;

const fixed = (s: string) => s.replaceAll("\0", "").toWellFormed();

// Text Postgres can hold, all through it.
export function mended(v: unknown): unknown {
  if (typeof v === "string") return fixed(v);
  if (Array.isArray(v)) return v.map(mended);
  return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [fixed(k), mended(x)])) : v;
}

// Whether it holds things in things more than so many deep. No real event comes near, and reading one that does fails.
export const deeper = (v: unknown, most: number): boolean =>
  typeof v === "object" && v !== null && (most === 0 || Object.values(v).some((x) => deeper(x, most - 1)));
export const MAX_DEPTH = 100;

// Queues events from a source: dedup, the plan's verdict, the raw log and the tail (B1, B4, B7).
// Connector events come here already mapped (D27). also: more work in the same transaction, as a
// pull's cursor, kept only if the events are (B183).
export async function enqueue(
  deps: Intake,
  source: Source,
  events: Event[],
  opts: {
    // Whether the page posted to its own site, for a website.
    ownOrigin?: boolean;
    // What the request itself says of its events, added once each has its id.
    says?: (events: Ready["event"][]) => Promise<void>;
    also?: (tx: Tx, fresh: number) => Promise<void>;
  } = {},
): Promise<void> {
  const receivedAt = deps.now();
  const rcv = receivedAt.toISOString();
  // Repeats inside one batch count once.
  const byId = new Map<string, Ready["event"]>();
  for (const e of events) {
    const event = {
      ...(cleanEvent(e as { context?: Record<string, unknown>; properties?: Record<string, unknown> }) as Event),
      messageId: e.messageId ?? newEventId(),
    };
    // Only the collector says an event came from a connected app (B186, B187), or that two ids are one
    // visitor's (B330).
    if (source.type !== "connector" && event.context && ("connector" in event.context || "sameAs" in event.context)) {
      const { connector: _, sameAs: __, ...context } = event.context;
      event.context = context;
    }
    if (!byId.has(event.messageId)) byId.set(event.messageId, event);
  }
  await opts.says?.([...byId.values()]);
  // Text Postgres can't hold would fail the write every time the site tried again.
  for (const [id, e] of byId) if (BROKEN.test(JSON.stringify(e))) byId.set(id, mended(e) as Ready["event"]);
  // The plan's verdict on each event (D15). A violation never fails the request.
  const { config, pages } = await published(deps, source.workspaceId);
  // B340: which of the workspace's page sources tracked it. A page can say anything, so only one it has.
  const viaOf = (e: Event) =>
    source.type === "browser" ? pages.find((p) => p.id === e.context?.["via"])?.id : undefined;
  // Each event's identifiers, hashed, for suppression (B91) and its raw log key (D12).
  const rules = identityRules(config);
  const hashed = (e: Event) => {
    const ids = identifiersOf(e, rules, source.country ?? undefined);
    // The identifier the router resolves the event by (D13), so a line belongs to the person
    // its event does, even on a shared device. An event naming nobody (a page-scoped id only)
    // shares the day's key, as no erasure can find it.
    const a = ids[0] ?? { type: "day", value: rcv.slice(0, 10) };
    return {
      hashes: ids.map((i) => idHash(i.type, i.value)),
      anchor: { type: a.type, value: idHash(a.type, a.value) },
    };
  };

  const job = {
    source,
    receivedAt,
    ownOrigin: opts.ownOrigin ?? null,
    events: [...byId.values()].map((event) => ({
      event,
      via: viaOf(event),
      verdict: check(config.plan, event),
      personal: personalPaths(config.plan, event),
      ...hashed(event),
    })),
  };
  if (opts.also) await deps.writer.write([job], opts.also);
  else await deps.writer.add(job);
}
