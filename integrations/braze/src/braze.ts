import { z } from "zod";
import { allowed, body, defineAudience, flag, traitsSetting, type PersonEvent } from "@olanva/plugin-kit/engagement";
import { commerce } from "@olanva/plugin-kit/standard";
import { resultFromResponse, type Result } from "@olanva/plugin-kit";

// Braze has no list API a self-hosted tool may use, so each audience is a boolean custom
// attribute, which a Braze segment filters on (D29). From Braze's docs, read 2026-12-21
// (prd/research/engagement-klaviyo-customerio-braze.md). Not verified against a live account.
// Every write updates existing people only, as Braze makes a new email subscribed (B12).

const INSTANCES = [
  "https://rest.iad-01.braze.com",
  "https://rest.iad-02.braze.com",
  "https://rest.iad-03.braze.com",
  "https://rest.iad-04.braze.com",
  "https://rest.iad-05.braze.com",
  "https://rest.iad-06.braze.com",
  "https://rest.iad-07.braze.com",
  "https://rest.iad-08.braze.com",
  "https://rest.us-10.braze.com",
  "https://rest.fra-01.braze.eu",
  "https://rest.fra-02.braze.eu",
  "https://rest.au-01.braze.com",
  "https://rest.id-01.braze.com",
  "https://rest.jp-01.braze.com",
  "https://rest.kr-01.braze.com",
] as const;

type Settings = { apiKey: string; instance: (typeof INSTANCES)[number]; traits: string[] };
const settings: z.ZodType<Settings> = z.object({
  apiKey: z
    .string()
    .min(20)
    .meta({ title: "REST API key", description: "With users.track, users.delete and users.export.ids." }),
  instance: z.enum(INSTANCES).meta({
    title: "REST endpoint",
    description: "Your Braze instance's REST endpoint, shown under Settings, APIs and identifiers.",
  }),
  traits: traitsSetting,
});

// Subscription and identity fields (B4, B8).
const RESERVED = [
  "email_subscribe",
  "push_subscribe",
  "subscription_groups",
  "external_id",
  "braze_id",
  "user_alias",
  "email",
  "phone",
  "_update_existing_only",
];

// A 2xx with errors failed some of the objects and kept the rest (B3), so it is returned as is.
async function call(path: string, json: unknown, s: Settings, fetcher: typeof fetch): Promise<any> {
  const res = await fetcher(`${s.instance}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${s.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify(json),
  });
  const b = await body(res);
  if (!res.ok) throw new Error(`Braze: ${b?.message ?? `HTTP ${res.status}`}`);
  return b;
}

// Names an event's properties cannot take (B4).
const EVENT_RESERVED = ["time", "event_name"];

// An order as Braze's own ecommerce events, which its revenue and lifetime value are read from. It needs what was
// bought, so one that doesn't say goes by its own name (recommended events, read 2026-12-23).
const SALES: Record<string, string> = {
  "Order Completed": "ecommerce.order_placed",
  "Order Refunded": "ecommerce.order_refunded",
};
function sale(e: PersonEvent): { name: string; properties: Record<string, unknown> } | undefined {
  const name = SALES[e.name];
  const c = commerce(e.properties);
  const products = c.products.filter((p) => p.id && p.price !== undefined);
  if (!name || !c.orderId || c.value === undefined || !c.currency || !products.length) return undefined;
  return {
    name,
    properties: {
      order_id: c.orderId,
      total_value: c.value,
      currency: c.currency,
      source: "web",
      products: products.map((p) => ({
        product_id: p.id,
        product_name: p.name ?? p.id,
        variant_id: p.id,
        quantity: p.quantity ?? 1,
        price: p.price,
      })),
    },
  };
}

const failure = (e: any) => new Error(`Braze: ${e?.type ?? JSON.stringify(e)}`);

// The objects Braze refused, by index, or a throw when an error names none.
function refusedOf(b: any): Set<number> {
  const errors: any[] = b?.errors ?? [];
  const at = new Set(errors.map((e) => e?.index).filter((i): i is number => Number.isInteger(i)));
  if (at.size < errors.length) throw failure(errors.find((e) => !Number.isInteger(e?.index)));
  return at;
}

export const braze = defineAudience<Settings>({
  name: "braze",
  title: "Braze",
  category: "messaging",
  settings,
  secrets: ["apiKey"],
  guide: [
    "In Braze, under Settings, APIs and identifiers, create a REST API key with users.track, users.delete and users.export.ids.",
    "Each audience sets a true or false attribute named after it, such as ol_repeat_buyers. Build a Braze segment on that attribute to use it.",
    "Only people already in Braze are updated, so the sync never adds anyone Braze could message. Someone who reaches Braze later is updated within a day.",
    "Events you choose go to users Braze already has, by your user id or else email, as custom events of the same name. Braze drops one for a user it lacks without saying so, so the log shows it as sent.",
  ],
  // Braze has no key check, so this asks for one made-up user: a good key gets an empty answer (B4).
  async check(s, ctx) {
    await call(
      "/users/export/ids",
      { external_ids: ["olanva-check"], fields_to_export: ["external_id"] },
      s,
      ctx.fetch,
    );
    return { ok: true, message: `Connected to Braze at ${new URL(s.instance).host}` };
  },
  audience: {
    mode: "delta",
    batchSize: 75,
    keys: [{ type: "email", kind: "email" }],
    plain: true,
    traits: (s) => s.traits,
    async create(name) {
      return flag(name);
    },
    async add(list, members, s, ctx) {
      const owner = members.flatMap((m, i) => (m.email ?? []).map(() => i));
      const attributes = members.flatMap((m) =>
        (m.email ?? []).map((email) => ({
          ...allowed(m.traits, RESERVED),
          email,
          [list]: true,
          _update_existing_only: true,
        })),
      );
      if (!attributes.length) return;
      const refused = refusedOf(await call("/users/track", { attributes }, s, ctx.fetch));
      return { refused: [...new Set([...refused].map((i) => owner[i]!))] };
    },
    async remove(list, members, s, ctx) {
      const attributes = members.flatMap((m) =>
        (m.email ?? []).map((email) => ({ email, [list]: null, _update_existing_only: true })),
      );
      if (attributes.length) refusedOf(await call("/users/track", { attributes }, s, ctx.fetch));
    },
  },
  // Up to 50 a request. Braze deletes one profile per email, the unidentified first.
  // B213: in update-only mode, so an event never makes a user (B14). By user id where the event has
  // one, else email. Braze keeps no event id, so a retried request may count an event twice.
  events: {
    batchSize: 75,
    skip: (e) => (e.userId || e.email ? undefined : "no user id or email to find the person in Braze by"),
    map: (e) => ({
      ...(e.userId ? { external_id: e.userId } : { email: e.email }),
      ...(sale(e) ?? {
        name: e.name,
        properties: allowed(
          Object.fromEntries(Object.entries(e.properties).filter(([k]) => !k.startsWith("$"))),
          EVENT_RESERVED,
        ),
      }),
      time: e.at,
      _update_existing_only: true,
    }),
    async send(payloads, s, ctx): Promise<Result[]> {
      const res = await ctx.fetch(`${s.instance}/users/track`, {
        method: "POST",
        headers: { authorization: `Bearer ${s.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ events: payloads }),
        ...(ctx.signal && { signal: ctx.signal }),
      });
      if (!res.ok) {
        const r = await resultFromResponse(res, ctx.now);
        return payloads.map(() => r);
      }
      // A 2xx with errors refused those events by index and kept the rest (B3).
      const b = await body(res);
      const errors: any[] = b?.errors ?? [];
      const at = new Map(
        errors.filter((e) => Number.isInteger(e?.index)).map((e) => [e.index as number, String(e.type ?? "refused")]),
      );
      if (at.size < errors.length)
        return payloads.map(() => ({
          ok: false,
          retryable: false,
          error: { message: `Braze: ${JSON.stringify(errors.find((e) => !Number.isInteger(e?.index)))}` },
        }));
      return payloads.map((_, i) =>
        at.has(i)
          ? { ok: false, retryable: false, error: { message: `Braze: ${at.get(i)}` } }
          : { ok: true, response: b },
      );
    },
  },
  async erase(people, s, ctx) {
    const list = [
      ...new Set(people.filter((p) => p.type === "email" && p.value).map((p) => p.value.trim().toLowerCase())),
    ];
    // Events go by user id, so someone with no email here can still be there.
    const ids = [...new Set(people.filter((p) => p.type === "user_id" && p.value).map((p) => p.value))];
    const send = async (json: unknown) => {
      const b = await call("/users/delete", json, s, ctx.fetch);
      if (b?.errors?.length) throw failure(b.errors[0]);
    };
    for (let i = 0; i < ids.length; i += 50) await send({ external_ids: ids.slice(i, i + 50) });
    for (let i = 0; i < list.length; i += 50)
      await send({
        email_addresses: list
          .slice(i, i + 50)
          .map((email) => ({ email, prioritization: ["unidentified", "most_recently_updated"] })),
      });
    return list.length || ids.length
      ? {
          status: "requested",
          message:
            "Braze deletes one profile per email, within minutes, with no way to check. Delete any duplicates in Braze",
        }
      : { status: "confirmed", message: "no email or user id to delete by" };
  },
});
