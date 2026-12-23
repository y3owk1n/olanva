import { prepare, type DestinationModule, type Prepared, type RoutedEvent } from "@olanva/destinations";
import { commerce } from "@olanva/spec/standard";
import { applyFields, sendable } from "./overrides.js";
import type { Config, DestinationConfig, EventRule } from "./schema.js";

type Body = Record<string, unknown>;

// The name config keys on: the event name for track, the call type otherwise.
export function eventKey(body: Body): string {
  return body["type"] === "track" ? String(body["event"]) : String(body["type"]);
}

// The rule routing an event to a destination, or undefined when it is not routed.
// A destination with no events map takes every event on its default path.
export function ruleFor(d: DestinationConfig, key: string): EventRule | undefined {
  const rule = d.events ? (d.events[key] ?? d.events["*"]) : {};
  return rule?.off ? undefined : rule;
}

// A destination's rules as its module reads them.
export function eventsOf(
  d: DestinationConfig,
  module: Pick<DestinationModule<any>, "onlyNamed" | "purchase"> | undefined,
): DestinationConfig["events"] {
  if (!module?.onlyNamed || !module.purchase) return d.events;
  const named = Object.entries(d.events ?? {}).filter(([k]) => k !== "*");
  return named.length || (d.events && !d.events["*"])
    ? Object.fromEntries(named)
    : { [module.purchase.event]: d.events?.["*"] ?? {} };
}

// An event the platform made itself, such as an audience entry.
export const system = (body: Body) =>
  (body["context"] as { library?: { name?: string } } | undefined)?.library?.name === "olanva";

// One a plugin tracked for our own reports, such as an answer to a question (D60).
const quiet = (body: Body) => (body["context"] as { quiet?: unknown } | undefined)?.quiet === true;

// Why a destination takes no copy of an event (B234).
export type Unrouted = "off" | "warehouse" | "audiences" | "not listed" | "elsewhere" | "renewal";
// The source an event came by.
export type From = { name: string; type: string };

// A site as config names it: its host, without www.
export function siteOf(url: unknown): string | undefined {
  try {
    return new URL(String(url)).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

// B343: whether an event is from where a destination takes them. A page's site counts, and a server's
// or an app's own name, or the site it says it is about. What the platform made is about a person and from nowhere.
export function comesFrom(d: DestinationConfig, body: Body, source: From): boolean {
  if (!d.from || system(body)) return true;
  const ctx = body["context"] as { site?: unknown; page?: { url?: unknown } } | undefined;
  const site = (typeof ctx?.site === "string" && ctx.site) || siteOf(ctx?.page?.url);
  return (
    (!!site && d.from.includes(`site:${site}`)) ||
    (source.type !== "browser" && d.from.includes(`source:${source.name}`))
  );
}

// The rule routing an event to a destination, or why there is none.
export function route(
  d: DestinationConfig,
  module: DestinationModule<any> | undefined,
  body: Body,
  source: From,
): { rule: EventRule } | { skip: Unrouted } {
  if (!d.enabled) return { skip: "off" };
  // A warehouse loads from the raw log instead (D34), and an audience destination syncs audiences (D25).
  if (module?.warehouse) return { skip: "warehouse" };
  if (module?.audience && !module.server) return { skip: "audiences" };
  const key = eventKey(body);
  // An event the platform made goes only where the destination names it (B77). So does any event
  // to an engagement tool, which takes only the events chosen for it (D29).
  const own = { ...d, events: eventsOf(d, module) };
  const rule =
    system(body) || quiet(body)
      ? own.events?.[key] && ruleFor(own, key)
      : module?.audience
        ? own.events && ruleFor(own, key)
        : ruleFor(own, key);
  if (!rule) return { skip: "not listed" };
  // A subscription's next payment is money, but no ad brought it this month (B374).
  if (module?.category === "ads" && (body["properties"] as { renewal?: unknown } | undefined)?.renewal === true)
    return { skip: "renewal" };
  return comesFrom(d, body, source) ? { rule } : { skip: "elsewhere" };
}

// B166: the ad destinations that get this event as their purchase.
export function purchasesFor(
  config: Config,
  catalogue: Record<string, DestinationModule<any>>,
  event: string,
): string[] {
  return Object.entries(config.destinations)
    .filter(([, d]) => {
      const p = catalogue[d.module]?.purchase;
      const rule = ruleFor({ ...d, events: eventsOf(d, catalogue[d.module]) }, event);
      return (
        d.enabled &&
        p &&
        catalogue[d.module]!.category === "ads" &&
        rule &&
        (rule.as ?? p.names[event] ?? event) === p.event
      );
    })
    .map(([name]) => name);
}

// `as` renames a track event for this destination, on both paths.
export function renamed<T extends Body>(body: T, rule: { as?: string | undefined } | undefined): T {
  return rule?.as && body["type"] === "track" ? { ...body, event: rule.as } : body;
}

// The event with its source's currency, when it has an amount and names none.
function priced<T extends Body>(body: T, currency: string | null | undefined): T {
  const props = (body["properties"] ?? {}) as Body;
  return currency && body["type"] === "track" && !props["currency"] && commerce(props).value !== undefined
    ? { ...body, properties: { ...props, currency } }
    : body;
}

// What a destination gets for a stored event: renamed by its rule, then the module's prepare
// step (D14). The worker, preview (B126) and test sends (B127) all use it.
// country: the event's source default (B45). currency: what its source charges in, for an amount
// that comes with none, as ad tools refuse a sale without one (D39). An amount is never changed
// into another currency on its way out.
export function payloadFor(
  module: DestinationModule<any>,
  d: DestinationConfig,
  body: RoutedEvent,
  settings: unknown,
  at: { receivedAt?: Date; country?: string | null; currency?: string | null } = {},
): Promise<Prepared> {
  const rule = ruleFor(d, eventKey(body));
  // A field rule reads what the tool may see and no more.
  const event = (module.sees ?? ((e) => e))(
    renamed(
      { ...priced(body, at.currency), ...(at.receivedAt ? { receivedAt: at.receivedAt.toISOString() } : {}) },
      rule,
    ) as RoutedEvent,
  );
  if (!sendable(rule, event)) return Promise.resolve({ skip: "condition" });
  return prepare(module, event, settings, {
    ...(at.country && { country: at.country }),
    ...(rule?.fields?.length && { override: (payload: unknown) => applyFields(payload, rule.fields!, event) }),
  });
}
