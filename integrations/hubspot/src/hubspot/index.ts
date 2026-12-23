import { z } from "zod";
import { contact } from "@olanva/plugin-kit/standard";
import { defineDestination, resultFromResponse, type Issue, type Result } from "@olanva/plugin-kit";

// HubSpot contacts, upserted by email (prd/research.md, read 2026-12-21). Up to 100 a request.
const API = "https://api.hubapi.com";

const settings = z.object({
  accessToken: z
    .string()
    .min(1)
    .meta({ title: "Access token", description: "A private app's token with the crm.objects.contacts.write scope." }),
  properties: z
    .record(z.string().min(1), z.string().regex(/^[a-z0-9_]+$/))
    .default({ firstName: "firstname", lastName: "lastname", phone: "phone", company: "company" })
    .meta({
      title: "Traits to properties",
      description: "One per line, trait: HubSpot property, such as plan: plan_name",
    }),
});
type Settings = z.infer<typeof settings>;
type Upsert = { email: string; properties: Record<string, string> };

export const hubspot = defineDestination<Settings>({
  name: "hubspot",
  title: "HubSpot",
  category: "other",
  settings,
  secrets: ["accessToken"],
  defaultPath: "server",
  guide: [
    "In HubSpot, Development, Legacy apps, create an app with the scopes crm.objects.contacts.read and crm.objects.contacts.write",
    "Copy its access token",
  ],
  // An identify's traits, named as the settings say, on the contact with its email.
  map(event, s) {
    if (event.type !== "identify") return null;
    const email = contact(event).email?.trim().toLowerCase();
    const traits = {
      ...((event["context"] as any)?.["traits"] ?? {}),
      ...((event["traits"] as object) ?? {}),
    } as Record<string, unknown>;
    const properties: Record<string, string> = {};
    for (const [trait, prop] of Object.entries(s.properties)) {
      const v = traits[trait];
      if (v !== undefined && v !== null && typeof v !== "object") properties[prop] = String(v);
    }
    return { email: email ?? "", properties } satisfies Upsert;
  },
  validate(payload) {
    const issues: Issue[] = [];
    if (!(payload as Upsert).email.includes("@")) issues.push({ field: "email", message: "a contact needs an email" });
    return issues;
  },
  // GDPR delete by email: permanent, and an email HubSpot does not have is blocklisted. Not
  // verified against a live portal, nor which scope it needs (prd/research.md).
  async erase(ids, s, ctx) {
    const emails = ids.filter((i) => i.type === "email").map((i) => i.value);
    if (emails.length === 0)
      return { status: "confirmed", message: "holds no contact for this person, as contacts are written by email" };
    for (const email of emails) {
      const res = await ctx.fetch(`${API}/crm/v3/objects/contacts/gdpr-delete`, {
        method: "POST",
        headers: { authorization: `Bearer ${s.accessToken}`, "content-type": "application/json" },
        body: JSON.stringify({ objectId: email, idProperty: "email" }),
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });
      if (!res.ok)
        return { status: "failed", message: `HubSpot answered ${res.status}: ${(await res.text()).slice(0, 300)}` };
    }
    return {
      status: "confirmed",
      message: `deleted ${emails.length === 1 ? "the contact" : `${emails.length} contacts`} for good`,
    };
  },
  maxEventAgeMs: 365 * 86_400_000,
  sentLabel: "saved in HubSpot",
  errors: [
    {
      match: /authentication|expired|invalid.*token|401/i,
      field: "accessToken",
      fix: "Create a new access token for the private app in HubSpot, under Development, Legacy apps.",
    },
  ],
  app: {
    async account(s, ctx) {
      const res = await ctx.fetch(`${API}/account-info/v3/details`, {
        headers: { authorization: `Bearer ${s.accessToken}` },
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });
      const body = (await res.json().catch(() => ({}))) as { portalId?: number };
      if (!res.ok || body.portalId === undefined)
        throw new Error(`HubSpot answered ${res.status} for its account details`);
      return String(body.portalId);
    },
    write: (p) => ({ key: `contact:${(p as Upsert).email}`, values: (p as Upsert).properties }),
    only: (p, values) => ({ ...(p as Upsert), properties: values }),
  },
  server: {
    batchSize: 100,
    async send(payloads, s, ctx) {
      const inputs = (payloads as Upsert[]).map((p) => ({
        idProperty: "email",
        id: p.email,
        properties: { ...p.properties, email: p.email },
      }));
      let result: Result;
      try {
        const res = await ctx.fetch(`${API}/crm/v3/objects/contacts/batch/upsert`, {
          method: "POST",
          headers: { authorization: `Bearer ${s.accessToken}`, "content-type": "application/json" },
          body: JSON.stringify({ inputs }),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        result = await resultFromResponse(res, ctx.now);
      } catch (err) {
        result = { ok: false, retryable: true, error: { message: `could not reach HubSpot: ${String(err)}` } };
      }
      return payloads.map(() => result);
    },
  },
});

export const fixtures = [
  {
    name: "an identify becomes a contact upsert by email with the mapped traits",
    settings: { accessToken: "pat-1", properties: { firstName: "firstname", plan: "plan_name" } },
    event: {
      type: "identify",
      messageId: "m1",
      userId: "u1",
      traits: { email: "Ann@Shop.Example", firstName: "Ann", plan: "gold", address: { city: "x" } },
    },
    expected: { email: "ann@shop.example", properties: { firstname: "Ann", plan_name: "gold" } },
  },
];
