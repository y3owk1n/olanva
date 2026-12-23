import { createHash } from "node:crypto";
import { z } from "zod";
import type { Member } from "@olanva/plugin-kit";
import { allowed, body, defineAudience, oneByOne, traitsSetting } from "@olanva/plugin-kit/engagement";

// Customer.io manual segments (D29). From Customer.io's docs, read 2026-12-21
// (prd/research/engagement-klaviyo-customerio-braze.md). Not verified against a live account.
// A segment add skips people Customer.io does not have, and traits go with _update, which never
// makes anyone, as a new person could be messaged.

type Settings = { apiKey: string; traits: string[] };
const settings: z.ZodType<Settings> = z.object({
  apiKey: z
    .string()
    .regex(/^sk_(us|eu)_\w+$/, "an App API key, starting sk_us_ or sk_eu_")
    .meta({ title: "API key", description: "A private key, which serves both the Track and App APIs." }),
  traits: traitsSetting,
});
// Subscription, ordering and identity fields (C5).
const RESERVED = [
  "unsubscribed",
  "cio_subscription_preferences",
  "created_at",
  "_update",
  "_timestamp",
  "_timestamp_ms",
  "id",
  "email",
  "cio_id",
];

// The key's prefix names its region (C4).
const hosts = (s: Settings) =>
  s.apiKey.startsWith("sk_eu_")
    ? { track: "https://track-eu.customer.io", app: "https://api-eu.customer.io" }
    : { track: "https://track.customer.io", app: "https://api.customer.io" };

async function call(
  url: string,
  init: { method?: string; json?: unknown },
  s: Settings,
  fetcher: typeof fetch,
): Promise<any> {
  const res = await fetcher(url, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${s.apiKey}`, "content-type": "application/json" },
    ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
  });
  const b = await body(res);
  if (!res.ok)
    throw new Error(`Customer.io: ${b?.meta?.errors?.[0] ?? b?.errors?.[0]?.message ?? `HTTP ${res.status}`}`);
  return b;
}

const emails = (members: Member[]) => [...new Set(members.flatMap((m) => m.email ?? []))];
const segment = (s: Settings, list: string, action: "add_customers" | "remove_customers") =>
  `${hosts(s).track}/api/v1/segments/${encodeURIComponent(list)}/${action}?id_type=email`;

// Customer.io compares dates in segments only as seconds since 1970, and takes text for text.
const DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2}))?$/;
function dated<T>(v: T): T {
  if (typeof v === "string")
    return (DATE.test(v) && !Number.isNaN(Date.parse(v)) ? Math.floor(Date.parse(v) / 1000) : v) as T;
  if (Array.isArray(v)) return v.map(dated) as T;
  return v && typeof v === "object" ? (Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dated(x)])) as T) : v;
}

// Customer.io dedupes an event by a ULID. Ours is made from the event's time and id, so the same
// event always has the same one.
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function ulid(at: string, id: string): string {
  const bytes = Buffer.concat([Buffer.alloc(6), createHash("sha256").update(id).digest().subarray(0, 10)]);
  bytes.writeUIntBE(Math.max(0, Date.parse(at)), 0, 6);
  let n = BigInt(`0x${bytes.toString("hex")}`);
  let out = "";
  for (let i = 0; i < 26; i++) {
    out = CROCKFORD[Number(n & 31n)] + out;
    n >>= 5n;
  }
  return out;
}
// Event data fields that change how Customer.io sends a message (C3).
const EVENT_RESERVED = ["from_address", "recipient", "reply_to"];

export const customerio = defineAudience<Settings>({
  name: "customerio",
  title: "Customer.io",
  category: "messaging",
  settings,
  secrets: ["apiKey"],
  guide: [
    "In Customer.io, under Account settings, API credentials, create an App API key for the workspace.",
    "Each audience becomes a manual segment of its name. Only people already in Customer.io join it, so the sync never adds anyone Customer.io could message. Someone who reaches Customer.io later joins within a day.",
    "Events you choose go to people by your user id, the id they have in Customer.io. Someone known only by email there gets no events, and neither does a user id that is an email.",
  ],
  async check(s, ctx) {
    const b = await call(`${hosts(s).track}/api/v1/accounts/region`, {}, s, ctx.fetch);
    return { ok: true, message: `Connected to Customer.io (${b?.region ?? "unknown region"})` };
  },
  audience: {
    mode: "delta",
    batchSize: 1000,
    keys: [{ type: "email", kind: "email" }],
    plain: true,
    traits: (s) => s.traits,
    // The App API lists segments with no filter, so the name is matched here.
    async create(name, s, ctx) {
      const all = await call(`${hosts(s).app}/v1/segments`, {}, s, ctx.fetch);
      const found = (all?.segments ?? []).find((x: any) => x.type === "manual" && x.name === name);
      if (found) return String(found.id);
      const made = await call(
        `${hosts(s).app}/v1/segments`,
        { method: "POST", json: { segment: { name, description: "Synced by Olanva" } } },
        s,
        ctx.fetch,
      );
      return String(made.segment.id);
    },
    async add(list, members, s, ctx) {
      for (const m of members) {
        const traits = dated(allowed(m.traits, RESERVED));
        if (!Object.keys(traits).length) continue;
        for (const email of m.email ?? [])
          await call(
            `${hosts(s).track}/api/v1/customers/${encodeURIComponent(email)}`,
            { method: "PUT", json: { ...traits, _update: true } },
            s,
            ctx.fetch,
          );
      }
      await call(segment(s, list, "add_customers"), { method: "POST", json: { ids: emails(members) } }, s, ctx.fetch);
    },
    async remove(list, members, s, ctx) {
      await call(
        segment(s, list, "remove_customers"),
        { method: "POST", json: { ids: emails(members) } },
        s,
        ctx.fetch,
      );
    },
  },
  // Suppress deletes the person and keeps them from being added again (C5).
  // B213: by user id only. The docs do not say whether an event makes a person Customer.io lacks,
  // and one made by id has no email to send to, so no event makes anyone emailable.
  events: {
    batchSize: 50,
    // The path takes an email as well as an id, so a user id that is an email could make a person to email.
    skip: (e) =>
      !e.userId
        ? "no user id. Customer.io gets events by the id people have there"
        : e.userId.includes("@")
          ? "the user id is an email, which Customer.io could make a new person from"
          : undefined,
    map: (e) => ({
      id: e.userId,
      body: {
        name: e.name,
        id: ulid(e.at, e.id),
        timestamp: Math.floor(Date.parse(e.at) / 1000),
        data: dated(allowed(e.properties, EVENT_RESERVED)),
      },
    }),
    send: (payloads, s, ctx) =>
      oneByOne(payloads, ctx, (p) =>
        ctx.fetch(`${hosts(s).track}/api/v1/customers/${encodeURIComponent(p.id)}/events`, {
          method: "POST",
          headers: { authorization: `Bearer ${s.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify(p.body),
          ...(ctx.signal && { signal: ctx.signal }),
        }),
      ),
  },
  async erase(people, s, ctx) {
    const list = [
      ...new Set(people.filter((p) => p.type === "email" && p.value).map((p) => p.value.trim().toLowerCase())),
    ];
    // Events go by user id, which may be all Customer.io has them by.
    for (const p of people) if (p.type === "user_id" && p.value && !list.includes(p.value)) list.push(p.value);
    for (const id of list)
      await call(
        `${hosts(s).track}/api/v1/customers/${encodeURIComponent(id)}/suppress`,
        { method: "POST" },
        s,
        ctx.fetch,
      );
    return list.length
      ? {
          status: "requested",
          message: "Customer.io deletes and suppresses the person in the background, with no way to check",
        }
      : { status: "confirmed", message: "no email or user id to delete by" };
  },
});
