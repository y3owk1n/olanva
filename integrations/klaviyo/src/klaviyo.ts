import { z } from "zod";
import type { Member } from "@olanva/plugin-kit";
import { body, defineAudience, oneByOne, traitsSetting } from "@olanva/plugin-kit/engagement";
import { commerce } from "@olanva/plugin-kit/standard";

// Klaviyo lists, with traits as profile properties (D29). From Klaviyo's docs, read 2026-12-21
// (prd/research/engagement-klaviyo-customerio-braze.md). Not verified against a live account.
const API = "https://a.klaviyo.com/api";
const REVISION = "2026-10-15";

type Settings = { apiKey: string; traits: string[] };
const settings: z.ZodType<Settings> = z.object({
  apiKey: z
    .string()
    .regex(/^pk_\w{20,}$/, "a private API key, starting pk_")
    .meta({
      title: "Private API key",
      description: "With full access to Profiles, Lists, Events and Data privacy, and read access to Accounts.",
    }),
  traits: traitsSetting,
});

async function call(
  path: string,
  init: { method?: string; json?: unknown },
  s: Settings,
  fetcher: typeof fetch,
): Promise<any> {
  const res = await fetcher(path.startsWith("https://") ? path : `${API}/${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Klaviyo-API-Key ${s.apiKey}`,
      revision: REVISION,
      accept: "application/vnd.api+json",
      "content-type": "application/vnd.api+json",
    },
    ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
  });
  const b = await body(res);
  if (!res.ok) throw new Error(`Klaviyo: ${b?.errors?.[0]?.detail ?? b?.errors?.[0]?.title ?? `HTTP ${res.status}`}`);
  return b;
}

const emails = (members: Member[]) => [...new Set(members.flatMap((m) => m.email ?? []))];
// Custom properties only. Klaviyo's own special properties start with $.
const custom = (traits: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(traits).filter(([k]) => !k.startsWith("$")));
// What a Klaviyo profile has of its own, by the names a trait may have. In properties, {{ first_name }} in an
// email stays empty.
const OWN: Record<string, string> = {
  first_name: "first_name",
  firstname: "first_name",
  last_name: "last_name",
  lastname: "last_name",
  organization: "organization",
  company: "organization",
  title: "title",
  image: "image",
  avatar: "image",
  locale: "locale",
};
const PLACE: Record<string, string> = {
  address1: "address1",
  street: "address1",
  address2: "address2",
  city: "city",
  region: "region",
  state: "region",
  country: "country",
  zip: "zip",
  postal_code: "zip",
  postalcode: "zip",
};
function person(traits: Record<string, unknown>): Record<string, unknown> {
  const own: Record<string, unknown> = {};
  const location: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(custom(traits))) {
    const key = k.toLowerCase();
    if (typeof v === "string" && Object.hasOwn(OWN, key)) own[OWN[key]!] = v;
    else if (typeof v === "string" && Object.hasOwn(PLACE, key)) location[PLACE[key]!] = v;
    else rest[k] = v;
  }
  return {
    ...own,
    ...(Object.keys(location).length && { location }),
    ...(Object.keys(rest).length && { properties: rest }),
  };
}
// The names Klaviyo's own numbers and ready-made flows look for in a shop it has no app for (guide to integrating a
// platform without a pre-built integration, read 2026-12-23).
const METRICS: Record<string, string> = {
  "Order Completed": "Placed Order",
  "Order Refunded": "Refunded Order",
  "Checkout Started": "Started Checkout",
  "Product Viewed": "Viewed Product",
  "Product Added": "Added to Cart",
};
// Klaviyo filters take a quoted string, so a quote or backslash in an email is escaped.
const quoted = (v: string) => `"${v.replace(/["\\]/g, "\\$&")}"`;

// Klaviyo's own profile ids for these. People it does not have are left out.
async function ids(
  list: string[],
  s: Settings,
  fetcher: typeof fetch,
  field: "email" | "phone_number" | "external_id" = "email",
): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < list.length; i += 100) {
    let url: string | undefined = `${API}/profiles?filter=${encodeURIComponent(
      `any(${field},[${list
        .slice(i, i + 100)
        .map(quoted)
        .join(",")}])`,
    )}&page[size]=100&fields[profile]=email`;
    while (url) {
      const page: any = await call(url, {}, s, fetcher);
      for (const p of page?.data ?? []) out.push(String(p.id));
      url = page?.links?.next ?? undefined;
    }
  }
  return out;
}

const headers = (s: Settings) => ({
  authorization: `Klaviyo-API-Key ${s.apiKey}`,
  revision: REVISION,
  accept: "application/vnd.api+json",
  "content-type": "application/vnd.api+json",
});
const E164 = /^\+[1-9]\d{7,14}$/;
// Revenue, as Klaviyo's value on the event.
const value = (p: Record<string, unknown>) =>
  [p["revenue"], p["value"], p["total"]].find((v): v is number => typeof v === "number" && Number.isFinite(v));

export const klaviyo = defineAudience<Settings>({
  name: "klaviyo",
  title: "Klaviyo",
  category: "messaging",
  settings,
  secrets: ["apiKey"],
  guide: [
    "In Klaviyo, under Settings, API keys, create a private key with full access to Profiles, Lists and Data privacy, and read access to Accounts.",
    "Each audience becomes a Klaviyo list of its name. People are added without subscribing them, so a flow sends only to those who consented in Klaviyo.",
    "Events you choose arrive as Klaviyo metrics, so a flow can start from them. Orders, checkouts and products go by Klaviyo's own names, such as Placed Order. The key needs Events write access too.",
  ],
  async check(s, ctx) {
    const b = await call("accounts", {}, s, ctx.fetch);
    const name = b?.data?.[0]?.attributes?.contact_information?.organization_name;
    return { ok: true, message: `Connected to the Klaviyo account ${name ?? b?.data?.[0]?.id ?? ""}`.trim() };
  },
  audience: {
    mode: "delta",
    // A bulk import takes 5MB, so traits leave room at 1,000 people.
    batchSize: 1000,
    keys: [{ type: "email", kind: "email" }],
    plain: true,
    traits: (s) => s.traits,
    async create(name, s, ctx) {
      const found = await call(`lists?filter=${encodeURIComponent(`equals(name,${quoted(name)})`)}`, {}, s, ctx.fetch);
      if (found?.data?.[0]?.id) return String(found.data[0].id);
      const made = await call(
        "lists",
        { method: "POST", json: { data: { type: "list", attributes: { name } } } },
        s,
        ctx.fetch,
      );
      return String(made.data.id);
    },
    // A bulk import adds each person to the list by email, as a profile with no consent, so a
    // person it makes is not subscribed (K5, K6). It runs in the background, so the job is
    // watched for half a minute: failed profiles are counted, and the daily reconcile sends them
    // again. A job still running then is left to finish.
    async add(list, members, s, ctx) {
      const profiles = members.flatMap((m) =>
        (m.email ?? []).map((email) => ({ type: "profile", attributes: { email, ...(m.traits && person(m.traits)) } })),
      );
      if (!profiles.length) return;
      const job = await call(
        "profile-bulk-import-jobs",
        {
          method: "POST",
          json: {
            data: {
              type: "profile-bulk-import-job",
              attributes: { profiles: { data: profiles } },
              relationships: { lists: { data: [{ type: "list", id: list }] } },
            },
          },
        },
        s,
        ctx.fetch,
      );
      for (let i = 0; i < 30; i++) {
        const a = (await call(`profile-bulk-import-jobs/${job.data.id}`, {}, s, ctx.fetch))?.data?.attributes ?? {};
        if (a.status === "cancelled") throw new Error("Klaviyo: the import job was cancelled");
        if (a.status === "complete") {
          if (profiles.length && a.failed_count >= profiles.length)
            throw new Error(`Klaviyo: the import job took none of ${profiles.length} profiles`);
          return { skipped: a.failed_count ?? 0 };
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
    },
    // Removing from a list leaves the person's consent as it was (K4).
    async remove(list, members, s, ctx) {
      const found = await ids(emails(members), s, ctx.fetch);
      for (let i = 0; i < found.length; i += 1000)
        await call(
          `lists/${list}/relationships/profiles`,
          { method: "DELETE", json: { data: found.slice(i, i + 1000).map((id) => ({ type: "profile", id })) } },
          s,
          ctx.fetch,
        );
    },
  },
  // B213: a metric on the person's profile, deduped by our event id per profile and metric. Klaviyo
  // makes a profile it lacks with no consent, as the sync does (K5).
  events: {
    batchSize: 50,
    skip: (e) =>
      e.email || e.userId || (e.phone && E164.test(e.phone))
        ? undefined
        : "no email, phone or user id to find the person in Klaviyo by",
    map: (e) => {
      const v = value(e.properties);
      const { currency } = commerce(e.properties);
      const profile = {
        ...(e.email && { email: e.email }),
        ...(e.phone && E164.test(e.phone) && { phone_number: e.phone }),
        ...(e.userId && { external_id: e.userId }),
      };
      return {
        data: {
          type: "event",
          attributes: {
            time: e.at,
            unique_id: e.id,
            properties: custom(e.properties),
            ...(v !== undefined && { value: v, ...(currency && { value_currency: currency }) }),
            metric: { data: { type: "metric", attributes: { name: METRICS[e.name] ?? e.name } } },
            profile: { data: { type: "profile", attributes: profile } },
          },
        },
      };
    },
    send: (payloads, s, ctx) =>
      oneByOne(payloads, ctx, (p) =>
        ctx.fetch(`${API}/events`, {
          method: "POST",
          headers: headers(s),
          body: JSON.stringify(p),
          ...(ctx.signal && { signal: ctx.signal }),
        }),
      ),
  },
  // One deletion job per profile, found by all it can be there by. Klaviyo offers no status to check.
  async erase(people, s, ctx) {
    const by = { email: "email", phone: "phone_number", user_id: "external_id" } as const;
    const list = new Set<string>();
    for (const [type, field] of Object.entries(by)) {
      const values = [
        ...new Set(
          people
            .filter((p) => p.type === type && p.value)
            .map((p) => (type === "email" ? p.value.trim().toLowerCase() : p.value)),
        ),
      ];
      for (const id of values.length ? await ids(values, s, ctx.fetch, field) : []) list.add(id);
    }
    for (const id of list)
      await call(
        "data-privacy-deletion-jobs",
        {
          method: "POST",
          json: {
            data: { type: "data-privacy-deletion-job", attributes: { profile: { data: { type: "profile", id } } } },
          },
        },
        s,
        ctx.fetch,
      );
    return list.size
      ? {
          status: "requested",
          message:
            "Klaviyo deletes the profile in the background and offers no way to check. See its Deleted Profiles page",
        }
      : { status: "confirmed", message: "Klaviyo holds no profile for this person" };
  },
});
