import { z } from "zod";
import { defineSource, text, type Page, type SourceEvent } from "@olanva/plugin-kit";

// Salesforce leads, contacts and opportunities, pulled (D27, B183, B184). Facts from the REST
// guide v68.0 (prd/research.md). SystemModstamp is the cursor: it is indexed and moves for changes
// made by automation too. Paged by nextRecordsUrl. The cursor stays MARGIN behind, like HubSpot's.
const VERSION = "v62.0";
const MARGIN = 5 * 60_000;
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

const settings = z.object({
  domain: z
    .string()
    .regex(
      /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(my\.salesforce\.com|my\.salesforce-sites\.com)$/i,
      "your My Domain host, such as acme.my.salesforce.com",
    )
    .meta({ title: "My Domain", description: "Setup, My Domain, such as acme.my.salesforce.com" }),
  leads: z.boolean().default(true).meta({ title: "Read leads" }),
  contacts: z.boolean().default(true).meta({ title: "Read contacts" }),
  opportunities: z.boolean().default(true).meta({ title: "Read opportunities" }),
  converted: z
    .string()
    .max(200)
    .default("Lead Converted")
    .meta({ title: "Lead converted event", description: "Empty sends no event when a lead converts" }),
  stages: z.record(z.string().min(1).max(100), z.string().min(1).max(200)).default({ "Closed Won": "Deal Won" }).meta({
    title: "Opportunity stage events",
    description: "One per line, stage: event, such as Closed Won: Deal Won",
  }),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional()
    .meta({ title: "Currency", description: "The org's currency, such as USD" }),
  // CurrencyIsoCode exists only in multi-currency orgs, and naming it elsewhere fails the query.
  multiCurrency: z
    .boolean()
    .default(false)
    .meta({ title: "Multi-currency org", description: "Read each opportunity's own currency" }),
  consent: z.record(z.string(), z.string().regex(FIELD)).default({}).meta({
    title: "Consent fields",
    description:
      "One per line, purpose: a checkbox field on leads and contacts, such as marketing: Marketing_Opt_In__c",
  }),
  visitorField: z.string().regex(FIELD).optional().meta({
    title: "Visitor id field",
    description: "The lead and contact field holding the visitor's id, by its API name, such as Visitor_Id__c",
  }),
  formField: z
    .string()
    .regex(/^[A-Za-z0-9_]{1,80}$/)
    .optional()
    .meta({
      title: "Visitor id form field",
      description:
        "The hidden input's name in your forms, when it differs from the field's API name. In Web-to-Lead it is the field's id, such as 00N5e00000AbCdE",
    }),
  leadIdField: z
    .string()
    .regex(FIELD)
    .optional()
    .meta({ title: "Meta lead id field", description: "The lead and contact field holding the Lead Ads lead id" }),
  tiktokLeadIdField: z
    .string()
    .regex(FIELD)
    .optional()
    .meta({ title: "TikTok lead id field", description: "The lead and contact field holding the TikTok lead id" }),
});
type Settings = z.infer<typeof settings>;
type Cursor = { Lead?: number; Contact?: number; Opportunity?: number };
type Row = Record<string, any> & { Id: string; SystemModstamp: string };
type Api = { fetch: typeof fetch; base: string; token: string };

const time = (v: unknown): number | undefined => {
  const s = text(v);
  if (!s) return undefined;
  // Salesforce writes +0000 with no colon, which Date.parse reads in every engine once fixed.
  const n = Date.parse(s.replace(/([+-]\d\d)(\d\d)$/, "$1:$2"));
  return Number.isFinite(n) ? n : undefined;
};
const iso = (ms: number) => new Date(ms).toISOString();
// SOQL takes datetimes unquoted, to the second.
const literal = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

const DAY = 86_400_000;
// ConvertedDate has no time. Taken as the start of its day, a lead who clicked and converted on one day would
// have converted first, and no ad could be given it. The record's last change is it when that was soon after,
// else the day's end.
const convertedAt = (day: number, changed: number) =>
  changed >= day && changed < day + 1.5 * DAY ? changed : Math.min(day + DAY - 1000, changed);

async function get(api: Api, path: string): Promise<any> {
  const res = await api.fetch(`${api.base}${path}`, { headers: { authorization: `Bearer ${api.token}` } });
  const body: any = await res.json().catch(() => ({}));
  if (res.status === 401)
    throw new Error(
      "Salesforce refused the session. Check the connected app's client credentials flow and its run-as user",
    );
  if (!res.ok) throw new Error(`Salesforce answered ${res.status}: ${text(body?.[0]?.message) ?? "no message"}`);
  return body;
}

async function* changed(
  api: Api,
  object: string,
  fields: string[],
  since: number,
): AsyncGenerator<{ rows: Row[]; newest: number }> {
  const soql = `SELECT ${fields.join(", ")} FROM ${object} WHERE SystemModstamp >= ${literal(since)} ORDER BY SystemModstamp ASC, Id ASC`;
  let next: string | undefined = `/services/data/${VERSION}/query?q=${encodeURIComponent(soql)}`;
  while (next) {
    const r = await get(api, next);
    const rows: Row[] = Array.isArray(r.records) ? r.records : [];
    if (rows.length) yield { rows, newest: rows.reduce((n, x) => Math.max(n, time(x.SystemModstamp) ?? n), since) };
    next = r.done ? undefined : text(r.nextRecordsUrl);
  }
}

// A lead or contact as an identify, with its consent fields and the ids it is known by. A lead and
// a contact are different records, and a CRM id type is one per person (D13), so a lead's id has
// its own type. A converted lead names its contact, which joins the two.
function person(row: Row, kind: "lead" | "contact", s: Settings): SourceEvent {
  const modified = time(row.SystemModstamp)!;
  const created = time(row["CreatedDate"]);
  const record = `${kind}:${row.Id}`;
  const traits = Object.fromEntries(
    Object.entries({
      email: row["Email"],
      phone: row["Phone"],
      firstName: row["FirstName"],
      lastName: row["LastName"],
      company: row["Company"],
      leadStatus: row["Status"],
    }).filter(([, v]) => text(v)),
  );
  const ids = [
    { type: kind === "lead" ? "salesforce_lead_id" : "salesforce_id", id: row.Id },
    ...(text(row["ConvertedContactId"]) ? [{ type: "salesforce_id", id: row["ConvertedContactId"] as string }] : []),
  ];
  const lead = s.leadIdField ? text(row[s.leadIdField]) : undefined;
  if (lead && /^\d+$/.test(lead)) ids.push({ type: "meta_lead_id", id: lead });
  const tiktok = s.tiktokLeadIdField ? text(row[s.tiktokLeadIdField]) : undefined;
  if (tiktok && /^\d+$/.test(tiktok)) ids.push({ type: "tiktok_lead_id", id: tiktok });
  const visitor = s.visitorField ? text(row[s.visitorField]) : undefined;
  const consent = Object.entries(s.consent).flatMap(([purpose, field]) =>
    typeof row[field] === "boolean"
      ? [
          {
            purpose,
            granted: row[field] as boolean,
            at: iso(modified),
            ...(created !== undefined && { since: iso(created) }),
          },
        ]
      : [],
  );
  return {
    type: "identify",
    dedupKey: `${record}:${modified}`,
    record,
    timestamp: iso(modified),
    ...(visitor && { anonymousId: visitor }),
    traits,
    context: { externalIds: ids },
    ...(consent.length && { consent }),
  };
}

export const salesforce = defineSource({
  name: "salesforce",
  title: "Salesforce",
  kind: "pull",
  crm: true,
  settings,
  secrets: ["clientId", "clientSecret"],
  guide: [
    "In Salesforce Setup, create an external client app (or connected app) with OAuth, the scope api, and the client credentials flow on",
    "Set its run-as user to one that can read leads, contacts and opportunities",
    "Copy the consumer key and secret",
  ],
  async *pull({ cursor, start, settings: s, secrets, fetch }): AsyncGenerator<Page> {
    if (!secrets["clientId"] || !secrets["clientSecret"]) throw new Error("no Salesforce client id and secret saved");
    const res = await fetch(`https://${s.domain}/services/oauth2/token`, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${secrets["clientId"]}:${secrets["clientSecret"]}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    const token: any = await res.json().catch(() => ({}));
    if (!res.ok || !text(token.access_token))
      throw new Error(`Salesforce refused the client credentials: ${text(token.error_description) ?? res.status}`);
    // The id is .../id/<org>/<user>: the org is the account events come from (B187).
    const account =
      String(token.id ?? "")
        .split("/")
        .slice(-2)[0] ?? "";
    const api: Api = { fetch, base: text(token.instance_url) ?? `https://${s.domain}`, token: token.access_token };
    const at: Cursor = { ...(cursor as Cursor | null) };
    const begin = start.getTime();
    const extra = [
      ...Object.values(s.consent),
      ...(s.visitorField ? [s.visitorField] : []),
      ...(s.leadIdField ? [s.leadIdField] : []),
      ...(s.tiktokLeadIdField ? [s.tiktokLeadIdField] : []),
    ];
    const read = async function* (
      object: keyof Cursor,
      fields: string[],
      map: (rows: Row[]) => Pick<Page, "events" | "rejected">,
    ) {
      for await (const { rows, newest } of changed(
        api,
        object,
        [...new Set(["Id", "SystemModstamp", "CreatedDate", ...fields])],
        at[object] ?? begin,
      )) {
        at[object] = Math.max(at[object] ?? begin, newest - MARGIN);
        yield { ...map(rows), cursor: { ...at }, account } satisfies Page;
      }
    };
    const only = (events: SourceEvent[]) => ({ events, rejected: [] });

    if (s.leads) {
      yield* read(
        "Lead",
        [
          "Email",
          "Phone",
          "FirstName",
          "LastName",
          "Company",
          "Status",
          "IsConverted",
          "ConvertedDate",
          "ConvertedContactId",
          ...extra,
        ],
        (rows) =>
          only(
            rows.flatMap((r) => {
              const out = [person(r, "lead", s)];
              const day = time(r["ConvertedDate"]);
              if (s.converted && r["IsConverted"] === true && day !== undefined && day >= begin - DAY)
                out.push({
                  type: "track",
                  event: s.converted,
                  dedupKey: `lead:${r.Id}:converted`,
                  timestamp: iso(convertedAt(day, time(r.SystemModstamp)!)),
                  properties: { lead_id: r.Id },
                  context: { externalIds: [{ type: "salesforce_lead_id", id: r.Id }] },
                });
              return out;
            }),
          ),
      );
    }
    if (s.contacts)
      yield* read("Contact", ["Email", "Phone", "FirstName", "LastName", ...extra], (rows) =>
        only(rows.map((r) => person(r, "contact", s))),
      );
    if (s.opportunities) {
      // An opportunity's events belong to its primary contact, or the first. A stage counts once, when entered
      // after the source was connected.
      const fields = [
        "StageName",
        "IsWon",
        "Amount",
        "LastStageChangeDate",
        ...(s.multiCurrency ? ["CurrencyIsoCode"] : []),
        "(SELECT ContactId FROM OpportunityContactRoles ORDER BY IsPrimary DESC LIMIT 1)",
      ];
      yield* read("Opportunity", fields, (rows) => {
        const events: SourceEvent[] = [];
        for (const r of rows) {
          // A won stage may be called anything. IsWon says it is one.
          const event = s.stages[String(r["StageName"])] ?? (r["IsWon"] === true ? s.stages["Closed Won"] : undefined);
          // Empty on one made in the stage it is still in.
          const at = time(r["LastStageChangeDate"]) ?? time(r["CreatedDate"]);
          if (!event || at === undefined || at < begin) continue;
          const contact = text(r["OpportunityContactRoles"]?.records?.[0]?.ContactId);
          const value = typeof r["Amount"] === "number" ? r["Amount"] : undefined;
          const currency = (s.multiCurrency && text(r["CurrencyIsoCode"])) || s.currency;
          events.push({
            type: "track",
            event,
            dedupKey: `opportunity:${r.Id}:${r["StageName"]}`,
            timestamp: iso(at),
            properties: {
              deal_id: r.Id,
              order_id: r.Id,
              stage: r["StageName"],
              ...(value !== undefined && { value }),
              ...(currency && { currency }),
            },
            // With nobody on it, it is still money won.
            context: {
              externalIds: contact ? [{ type: "salesforce_id", id: contact }] : [],
              deal: { salesforce_id: r.Id },
            },
          });
        }
        return { events, rejected: [] };
      });
    }
  },
});
