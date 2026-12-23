import { z } from "zod";
import { defineSource, text, type Page, type SourceEvent } from "@olanva/plugin-kit";

// HubSpot contacts and deals, pulled (D27, B183, B184). Search is sorted by last modified time,
// oldest first. It pages through at most 10,000 results, so a long backlog restarts from the last
// time read. Search lags writes a little, so the cursor stays MARGIN behind the newest record, and
// a record read twice gives the same event ids.
const API = "https://api.hubapi.com";
const PAGE = 100;
const SEARCH_CAP = 10_000;
const MARGIN = 5 * 60_000;

const settings = z.object({
  contacts: z.boolean().default(true).meta({ title: "Read contacts" }),
  deals: z.boolean().default(true).meta({ title: "Read deals" }),
  lifecycle: z
    .record(z.string().regex(/^[a-z0-9_]+$/), z.string().min(1).max(200))
    .default({ marketingqualifiedlead: "Lead Qualified", salesqualifiedlead: "Lead Qualified" })
    .meta({ title: "Lifecycle stage events", description: "One per line, stage: event, such as marketingqualifiedlead: Lead Qualified" }),
  dealStages: z
    .record(z.string().regex(/^[a-z0-9_-]+$/), z.string().min(1).max(200))
    .default({ closedwon: "Deal Won" })
    .meta({ title: "Deal stage events", description: "One per line, stage id: event, such as closedwon: Deal Won" }),
  consent: z
    .record(z.string(), z.string().regex(/^[a-z0-9_]+$/))
    .default({})
    .meta({ title: "Consent properties", description: "One per line, purpose: a contact property holding true or false, such as marketing: ads_opt_in" }),
  leadIdProperty: z
    .string()
    .regex(/^[a-z0-9_]+$/)
    .optional()
    .meta({ title: "Meta lead id property", description: "The contact property holding the Lead Ads lead id, for leads that came from Meta" }),
  tiktokLeadIdProperty: z
    .string()
    .regex(/^[a-z0-9_]+$/)
    .optional()
    .meta({ title: "TikTok lead id property", description: "The contact property holding the TikTok lead id, for leads that came from TikTok" }),
  visitorProperty: z
    .string()
    .regex(/^[a-z0-9_]+$/)
    .optional()
    .meta({ title: "Visitor id property", description: "The contact property your forms fill with the visitor's id (B202)" }),
});
type Settings = z.infer<typeof settings>;
type Cursor = { contacts?: number; deals?: number };
type Row = { id: string; properties: Record<string, string | null | undefined> };

const time = (v: unknown): number | undefined => {
  const s = text(v);
  if (!s) return undefined;
  const n = /^\d+$/.test(s) ? Number(s) : Date.parse(s);
  return Number.isFinite(n) ? n : undefined;
};
const iso = (ms: number) => new Date(ms).toISOString();
// When a record entered a stage. HubSpot's v2 stage properties replaced hs_date_entered_* and
// hs_lifecyclestage_*_date in November 2024. A hyphen in a stage id becomes an underscore.
const entered = (stage: string) => `hs_v2_date_entered_${stage.replace(/-/g, "_")}`;

async function call(ctx: { fetch: typeof fetch; token: string }, path: string, body: unknown): Promise<any> {
  const res = await ctx.fetch(`${API}${path}`, { method: "POST", headers: { authorization: `Bearer ${ctx.token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const out: any = await res.json().catch(() => ({}));
  if (res.status === 401) throw new Error("HubSpot refused the access token. Check the private app's token and its CRM read scopes");
  if (res.status === 429) throw new Error("HubSpot asked to slow down. The next pull continues from here");
  if (!res.ok) throw new Error(`HubSpot answered ${res.status}: ${text(out?.message) ?? "no message"}`);
  return out;
}

// Records of one object changed since `since`, page by page, with the time to resume from.
async function* changed(ctx: { fetch: typeof fetch; token: string }, object: "contacts" | "deals", modified: string, properties: string[], since: number): AsyncGenerator<{ rows: Row[]; newest: number }> {
  let from = since;
  let after: string | undefined;
  let read = 0;
  for (;;) {
    const r = await call(ctx, `/crm/v3/objects/${object}/search`, {
      filterGroups: [{ filters: [{ propertyName: modified, operator: "GTE", value: String(from) }] }],
      sorts: [{ propertyName: modified, direction: "ASCENDING" }],
      properties,
      limit: PAGE,
      ...(after && { after }),
    });
    const rows: Row[] = Array.isArray(r.results) ? r.results : [];
    const newest = rows.reduce((n, x) => Math.max(n, time(x.properties[modified]) ?? n), from);
    if (rows.length) yield { rows, newest };
    read += rows.length;
    after = text(r.paging?.next?.after);
    if (!after) return;
    // Near the search's cap: search again from the newest time read. Ties come again, as the same events.
    if (read + PAGE > SEARCH_CAP) {
      if (newest === from) throw new Error(`more than ${SEARCH_CAP} HubSpot ${object} share one modified time`);
      [from, after, read] = [newest, undefined, 0];
    }
  }
}

function contactEvents(row: Row, s: Settings, start: number): SourceEvent[] {
  const p = row.properties;
  const modified = time(p["lastmodifieddate"]) ?? start;
  const created = time(p["createdate"]);
  const record = `contact:${row.id}`;
  const traits = Object.fromEntries(
    Object.entries({ email: p["email"], phone: p["phone"], firstName: p["firstname"], lastName: p["lastname"], company: p["company"], lifecycleStage: p["lifecyclestage"] }).filter(([, v]) => text(v)),
  );
  const visitor = s.visitorProperty ? text(p[s.visitorProperty]) : undefined;
  const consent = Object.entries(s.consent).flatMap(([purpose, prop]) => {
    const v = text(p[prop])?.toLowerCase();
    return v === "true" || v === "false" ? [{ purpose, granted: v === "true", at: iso(modified), ...(created !== undefined && { since: iso(created) }) }] : [];
  });
  const lead = s.leadIdProperty ? text(p[s.leadIdProperty]) : undefined;
  const tiktok = s.tiktokLeadIdProperty ? text(p[s.tiktokLeadIdProperty]) : undefined;
  const context = {
    externalIds: [{ type: "hubspot_id", id: row.id }, ...(lead && /^\d+$/.test(lead) ? [{ type: "meta_lead_id", id: lead }] : []), ...(tiktok && /^\d+$/.test(tiktok) ? [{ type: "tiktok_lead_id", id: tiktok }] : [])],
  };
  const out: SourceEvent[] = [
    { type: "identify", dedupKey: `${record}:${modified}`, record, timestamp: iso(modified), ...(visitor && { anonymousId: visitor }), traits, context, ...(consent.length && { consent }) } as SourceEvent,
  ];
  // A stage counts when entered after the source was connected, so a first pull fires nothing old.
  for (const [stage, event] of Object.entries(s.lifecycle)) {
    const at = time(p[entered(stage)]);
    if (at !== undefined && at >= start) out.push({ type: "track", event, dedupKey: `${record}:${stage}`, timestamp: iso(at), properties: { stage }, context });
  }
  return out;
}

function dealEvents(row: Row, s: Settings, start: number, contact: string | undefined): SourceEvent[] {
  const p = row.properties;
  const out: SourceEvent[] = [];
  for (const [stage, event] of Object.entries(s.dealStages)) {
    const at = time(p[entered(stage)]);
    if (at === undefined || at < start) continue;
    const value = Number(p["amount"]);
    out.push({
      type: "track",
      event,
      dedupKey: `deal:${row.id}:${stage}`,
      timestamp: iso(at),
      properties: { deal_id: row.id, order_id: row.id, stage, ...(text(p["pipeline"]) && { pipeline: p["pipeline"] }), ...(Number.isFinite(value) && text(p["amount"]) && { value }), ...(text(p["deal_currency_code"]) && { currency: p["deal_currency_code"] }) },
      context: { externalIds: contact ? [{ type: "hubspot_id", id: contact }] : [], deal: { hubspot_id: row.id } },
    });
  }
  return out;
}

export const hubspot = defineSource({
  name: "hubspot",
  title: "HubSpot",
  kind: "pull",
  ownIds: ["hubspot_id"],
  crm: true,
  settings,
  secrets: ["accessToken"],
  guide: ["In HubSpot, Settings, Integrations, Private apps, create an app with the scopes crm.objects.contacts.read and crm.objects.deals.read", "Copy its access token"],
  async *pull({ cursor, start, settings: s, secrets, fetch }): AsyncGenerator<Page> {
    const token = secrets["accessToken"];
    if (!token) throw new Error("no HubSpot access token saved");
    const ctx = { fetch, token };
    const res = await fetch(`${API}/account-info/v3/details`, { headers: { authorization: `Bearer ${token}` } });
    const details = (await res.json().catch(() => ({}))) as { portalId?: number };
    if (res.status === 401) throw new Error("HubSpot refused the access token. Check the private app's token and its CRM read scopes");
    if (!res.ok || details.portalId === undefined) throw new Error(`HubSpot answered ${res.status} for its account details`);
    const account = String(details.portalId);
    const at: Cursor = { ...(cursor as Cursor | null) };
    const begin = start.getTime();
    if (s.contacts) {
      const props = ["email", "phone", "firstname", "lastname", "company", "lifecyclestage", "createdate", "lastmodifieddate", ...Object.keys(s.lifecycle).map(entered), ...Object.values(s.consent), ...(s.visitorProperty ? [s.visitorProperty] : []), ...(s.leadIdProperty ? [s.leadIdProperty] : []), ...(s.tiktokLeadIdProperty ? [s.tiktokLeadIdProperty] : [])];
      for await (const { rows, newest } of changed(ctx, "contacts", "lastmodifieddate", [...new Set(props)], at.contacts ?? begin)) {
        at.contacts = Math.max(at.contacts ?? begin, newest - MARGIN);
        yield { events: rows.flatMap((r) => contactEvents(r, s, begin)), rejected: [], cursor: { ...at }, account };
      }
    }
    if (s.deals) {
      const props = ["amount", "deal_currency_code", "pipeline", "dealstage", "hs_lastmodifieddate", ...Object.keys(s.dealStages).map(entered)];
      for await (const { rows, newest } of changed(ctx, "deals", "hs_lastmodifieddate", props, at.deals ?? begin)) {
        // Each deal's first contact, the person a deal's events belong to.
        const linked = await call(ctx, "/crm/v4/associations/deals/contacts/batch/read", { inputs: rows.map((r) => ({ id: r.id })) });
        const contactOf = new Map<string, string>();
        for (const l of Array.isArray(linked.results) ? linked.results : []) {
          const to = text(l?.to?.[0]?.toObjectId);
          if (to && text(l?.from?.id)) contactOf.set(text(l.from.id)!, to);
        }
        at.deals = Math.max(at.deals ?? begin, newest - MARGIN);
        const events: SourceEvent[] = [];
        const rejected: Page["rejected"] = [];
        for (const r of rows) {
          const made = dealEvents(r, s, begin, contactOf.get(r.id));
          if (made.length && !contactOf.has(r.id)) rejected.push({ reason: "a deal with no contact", sample: JSON.stringify({ id: r.id }) });
          else events.push(...made);
        }
        yield { events, rejected, cursor: { ...at }, account };
      }
    }
  },
});
