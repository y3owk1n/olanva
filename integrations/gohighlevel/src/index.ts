import { z } from "zod";
import { defineSource, text, type Plugin, type SourceEvent } from "@olanva/plugin-kit";

// Won deals from GoHighLevel, the CRM many agencies give their clients. From its API pages
// (marketplace.gohighlevel.com/docs/ghl/opportunities/search-opportunity, read 2026-12-23). Not verified against a
// live account.
const API = "https://services.leadconnectorhq.com";
const PAGE = 100;
// It can't be asked for what changed, only for won deals newest made first, so the last of them are looked through.
const LOOK = 1_000;
const DAY = 86_400_000;
const MARGIN = 5 * 60_000;

const settings = z.object({
  locationId: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{10,40}$/, "the location id, letters and digits")
    .meta({
      title: "Location id",
      description: "In the sub-account, under Settings, Business profile. It is in the address too, after /location/.",
    }),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, "three letters, such as USD")
    .meta({ title: "Currency", description: "What the deals are in, such as USD, as GoHighLevel doesn't say." }),
  won: z
    .string()
    .min(1)
    .max(200)
    .default("Deal Won")
    .meta({ title: "Won deal event", description: "The event a deal won after connecting becomes." }),
});
type Deal = {
  id?: string;
  name?: string;
  monetaryValue?: number;
  pipelineId?: string;
  lastStatusChangeAt?: string;
  createdAt?: string;
  contactId?: string | null;
  contact?: { id?: string; name?: string; email?: string; phone?: string };
  sort?: [number, string];
};
type Came = Record<string, unknown> & { gclid?: unknown; fbclid?: unknown };

const gohighlevel = defineSource({
  name: "gohighlevel",
  title: "GoHighLevel",
  kind: "pull",
  about: "Brings each deal won in, with the ad click GoHighLevel kept for it",
  crm: true,
  ownIds: ["gohighlevel_id"],
  settings,
  secrets: ["token"],
  guide: [
    "In the client's sub-account, open Settings, Private integrations, and make one with the scopes opportunities.readonly and contacts.readonly. Copy its token.",
    "Copy the location id from Settings, Business profile.",
    "The last 1,000 deals made are looked through every five minutes. Connect each client in their own workspace.",
  ],
  async *pull({ cursor, start, settings: s, secrets, fetch }) {
    const token = secrets["token"];
    if (!token) throw new Error("no GoHighLevel token saved");
    const get = async <T>(path: string): Promise<T> => {
      const res = await fetch(`${API}${path}`, {
        headers: { authorization: `Bearer ${token}`, version: "v3", accept: "application/json" },
      });
      const body = (await res.json().catch(() => ({}))) as T & { message?: unknown };
      if (res.status === 401)
        throw new Error("GoHighLevel refused the token. Make a new private integration and connect again");
      if (res.status === 429) throw new Error("GoHighLevel asked to slow down. The next read tries again");
      // Someone deleted since. Any other failure is read again, or the sale would lose its click.
      if (res.status === 404 && path.startsWith("/contacts/")) return {} as T;
      if (!res.ok) throw new Error(`GoHighLevel answered ${res.status}: ${text(body.message) ?? "no message"}`);
      return body;
    };
    const begin = start.getTime();
    const from = (cursor as { since?: number } | null)?.since ?? begin;
    let newest = from;
    const won: { deal: Deal & { id: string }; at: number }[] = [];
    let after = "";
    for (let read = 0; read < LOOK; read += PAGE) {
      const { opportunities = [] } = await get<{ opportunities?: Deal[] }>(
        `/opportunities/search?${new URLSearchParams({ locationId: s.locationId, status: "won", order: "added_desc", date: String(begin - 365 * DAY), limit: String(PAGE) })}${after}`,
      );
      for (const deal of opportunities) {
        const at = Date.parse(deal.lastStatusChangeAt ?? deal.createdAt ?? "");
        if (!deal.id || Number.isNaN(at) || at < begin || at <= from - MARGIN) continue;
        newest = Math.max(newest, at);
        won.push({ deal: { ...deal, id: deal.id }, at });
      }
      const last = opportunities.at(-1)?.sort;
      if (opportunities.length < PAGE || !last) break;
      after = `&${new URLSearchParams({ startAfter: String(last[0]), startAfterId: String(last[1]) })}`;
    }
    const events: SourceEvent[] = [];
    for (const { deal, at } of won.sort((a, b) => a.at - b.at)) {
      const contact = text(deal.contactId) ?? text(deal.contact?.id);
      const came = contact
        ? ((await get<{ contact?: { attributionSource?: Came } }>(`/contacts/${contact}`)).contact?.attributionSource ??
          {})
        : {};
      events.push(dealOf(deal, at, contact, came, s));
    }
    yield { events, rejected: [], cursor: { since: newest }, account: s.locationId };
  },
});

function dealOf(
  deal: Deal & { id: string },
  at: number,
  contact: string | undefined,
  came: Came,
  s: z.infer<typeof settings>,
): SourceEvent {
  const made = Date.parse(deal.createdAt ?? "");
  const [firstName, ...rest] = (text(deal.contact?.name) ?? "").split(" ");
  const traits = Object.fromEntries(
    Object.entries({
      email: text(deal.contact?.email),
      phone: text(deal.contact?.phone),
      firstName,
      lastName: rest.join(" "),
    }).filter(([, v]) => v),
  );
  const clicks = Object.fromEntries(
    Object.entries({ gclid: text(came.gclid), fbclid: text(came.fbclid) }).filter(([, v]) => v),
  );
  return {
    type: "track",
    event: s.won,
    dedupKey: `deal:${deal.id}:won`,
    timestamp: new Date(at).toISOString(),
    properties: {
      deal_id: deal.id,
      order_id: deal.id,
      ...(text(deal.name) && { name: deal.name }),
      ...(typeof deal.monetaryValue === "number" && { value: deal.monetaryValue, currency: s.currency }),
      ...(text(deal.pipelineId) && { pipeline: deal.pipelineId }),
    },
    context: {
      ...(Object.keys(traits).length && { traits }),
      // The click was before the deal was made, and it doesn't say when.
      ...(Object.keys(clicks).length && {
        clickIds: clicks,
        clickSeen: Object.fromEntries(Object.keys(clicks).map((k) => [k, Number.isNaN(made) ? at : made])),
      }),
      externalIds: contact ? [{ type: "gohighlevel_id", id: contact }] : [],
      deal: { gohighlevel_id: deal.id },
    },
  };
}

export const olanva: Plugin = { sources: [gohighlevel] };
