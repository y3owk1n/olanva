import { z } from "zod";
import type { Member } from "../module.js";
import { allowed, body, defineAudience, traitsSetting } from "../audiences/index.js";

// Customer.io manual segments (D29). From Customer.io's docs, read 2026-12-21
// (prd/research/engagement-klaviyo-customerio-braze.md). Not verified against a live account.
// A segment add skips people Customer.io does not have, and traits go with _update, which never
// makes anyone, as a new person could be messaged.

type Settings = { apiKey: string; traits: string[] };
const settings: z.ZodType<Settings> = z.object({
  apiKey: z.string().regex(/^sk_(us|eu)_\w+$/, "an App API key, starting sk_us_ or sk_eu_").meta({ title: "API key", description: "A private key, which serves both the Track and App APIs." }),
  traits: traitsSetting,
});
// Subscription, ordering and identity fields (C5).
const RESERVED = ["unsubscribed", "cio_subscription_preferences", "created_at", "_update", "_timestamp", "_timestamp_ms", "id", "email", "cio_id"];

// The key's prefix names its region (C4).
const hosts = (s: Settings) => (s.apiKey.startsWith("sk_eu_") ? { track: "https://track-eu.customer.io", app: "https://api-eu.customer.io" } : { track: "https://track.customer.io", app: "https://api.customer.io" });

async function call(url: string, init: { method?: string; json?: unknown }, s: Settings, fetcher: typeof fetch): Promise<any> {
  const res = await fetcher(url, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${s.apiKey}`, "content-type": "application/json" },
    ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
  });
  const b = await body(res);
  if (!res.ok) throw new Error(`Customer.io: ${b?.meta?.errors?.[0] ?? b?.errors?.[0]?.message ?? `HTTP ${res.status}`}`);
  return b;
}

const emails = (members: Member[]) => [...new Set(members.flatMap((m) => m.email ?? []))];
const segment = (s: Settings, list: string, action: "add_customers" | "remove_customers") => `${hosts(s).track}/api/v1/segments/${encodeURIComponent(list)}/${action}?id_type=email`;

export const customerio = defineAudience<Settings>({
  name: "customerio",
  title: "Customer.io",
  category: "messaging",
  settings,
  secrets: ["apiKey"],
  guide: [
    "In Customer.io, under Account settings, API credentials, create an App API key for the workspace.",
    "Each audience becomes a manual segment of its name. Only people already in Customer.io join it, so the sync never adds anyone Customer.io could message. Someone who reaches Customer.io later joins within a day.",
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
      const made = await call(`${hosts(s).app}/v1/segments`, { method: "POST", json: { segment: { name, description: "Synced by Fluxwren" } } }, s, ctx.fetch);
      return String(made.segment.id);
    },
    async add(list, members, s, ctx) {
      for (const m of members) {
        const traits = allowed(m.traits, RESERVED);
        if (!Object.keys(traits).length) continue;
        for (const email of m.email ?? []) await call(`${hosts(s).track}/api/v1/customers/${encodeURIComponent(email)}`, { method: "PUT", json: { ...traits, _update: true } }, s, ctx.fetch);
      }
      await call(segment(s, list, "add_customers"), { method: "POST", json: { ids: emails(members) } }, s, ctx.fetch);
    },
    async remove(list, members, s, ctx) {
      await call(segment(s, list, "remove_customers"), { method: "POST", json: { ids: emails(members) } }, s, ctx.fetch);
    },
  },
  // Suppress deletes the person and keeps them from being added again (C5).
  async erase(people, s, ctx) {
    const list = [...new Set(people.filter((p) => p.type === "email" && p.value).map((p) => p.value.trim().toLowerCase()))];
    for (const email of list) await call(`${hosts(s).track}/api/v1/customers/${encodeURIComponent(email)}/suppress`, { method: "POST" }, s, ctx.fetch);
    return list.length ? { status: "requested", message: "Customer.io deletes and suppresses the person in the background, with no way to check" } : { status: "confirmed", message: "no email to delete by" };
  },
});
