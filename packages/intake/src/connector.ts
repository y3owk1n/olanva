import { connectors } from "@olanva/catalogue";
import type { Db, Tx } from "@olanva/db";
import { deriveEventId } from "@olanva/ids";
import type { SourceEvent } from "@olanva/plugin-kit";
import { type Event, connectorEventSchema } from "@olanva/spec";
import { fromCodes } from "./codes.js";
import { type Source, shared, startIntake } from "./published.js";
import { MAX_EVENT_BYTES, enqueue } from "./queue.js";

// B344: two shops both have an order 101 and a customer 5. The second's carry its name.
function apartFrom<E extends Pick<SourceEvent, "properties" | "context">>(
  e: E,
  apart: string,
  own: readonly string[],
): E {
  const order = e.properties?.["order_id"];
  const ids = e.context?.["externalIds"] as { type: string; id: string }[] | undefined;
  return {
    ...e,
    ...(order !== undefined && { properties: { ...e.properties, order_id: `${apart}-${String(order)}` } }),
    ...(ids && {
      context: {
        ...e.context,
        externalIds: ids.map((x) => (own.includes(x.type) ? { ...x, id: `${apart}-${x.id}` } : x)),
      },
    }),
  };
}

// A connector's event on the wire. A key the site's own event also uses (shared) gives the same
// id as that event (B22). Otherwise the key is the source's own, so two sources never collide.
// Consent a record field gives rides as context.sourceConsent, dated when the field changed (B59).
export function connectorEvent(
  source: Source,
  { dedupKey, shared, consent, record: _, code: _c, ad: _a, ...e }: SourceEvent,
  now: Date,
  account?: string,
): Event | undefined {
  const module = connectors[source.module ?? ""];
  if (source.apart) e = apartFrom(e, source.apart, module?.ownIds ?? []);
  const key = shared ? (source.apart ? `${source.apart}-${dedupKey}` : dedupKey) : `${source.id}:${dedupKey}`;
  const changes = consent?.map(({ since: _s, ...x }) => ({ ...x, at: x.at || e.timestamp || now.toISOString() }));
  // The app it came from, so ads see a CRM's events as the CRM's own (B186). Not Segment's
  // context.app, which any SDK may send.
  const connector = {
    name: source.module,
    title: module?.title,
    ...(module?.crm && { crm: true }),
    ...(account && { account }),
  };
  const event = {
    ...e,
    messageId: deriveEventId(source.workspaceId, e.event ?? e.type, key),
    context: { ...e.context, connector, ...(changes?.length && { sourceConsent: changes }) },
  };
  const parsed = connectorEventSchema.safeParse(event);
  return parsed.success && Buffer.byteLength(JSON.stringify(event)) <= MAX_EVENT_BYTES
    ? (parsed.data as Event)
    : undefined;
}

// For the worker's pull runner (D27): a pulled page's events queued as the collector queues any,
// with the page's own bookkeeping (cursor, counts) in the same transaction.
export function connectorQueue(db: Db, opts: { now?: () => Date } = {}) {
  const deps = startIntake(db, opts);
  // invalid: how many events the connector made that are not valid ones. fresh: how many weren't here before.
  return async (
    source: Source,
    events: SourceEvent[],
    also: (tx: Tx, invalid: number, fresh: number) => Promise<void>,
    account?: string,
  ): Promise<void> => {
    const made = (await fromCodes(db, source.workspaceId, events, deps.now())).map((e) =>
      connectorEvent(source, e, deps.now(), account),
    );
    const valid = made.filter((e): e is Event => e !== undefined);
    return enqueue(deps, source, valid, { also: (tx, fresh) => also(tx, made.length - valid.length, fresh) });
  };
}
