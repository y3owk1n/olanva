import { z } from "zod";
import { defineSource, eventSetting, text, type SourceEvent } from "@olanva/plugin-kit";

// Leads from the form inside a Facebook or Instagram ad, which never come to the site. Read and not waited for, as
// Meta's webhook says only that there is a lead (marketing-api/guides/lead-ads/retrieving, read 2026-12-23). Not
// verified against a live Page.
const GRAPH = "https://graph.facebook.com/v27.0";
const MARGIN = 10 * 60_000;

const settings = z.object({
  pageId: z
    .string()
    .trim()
    .regex(/^\d{5,20}$/, "the Page's id, digits only")
    .meta({ title: "Page id", description: "On your Facebook Page, under About, Page transparency. Digits only." }),
  event: eventSetting("Lead Created"),
  told: z.boolean().default(false).meta({
    title: "My form's privacy notice says my ad tools hear how a lead turned out",
  }),
});
type Lead = {
  id?: string;
  created_time?: string;
  ad_id?: string;
  campaign_id?: string;
  campaign_name?: string;
  is_organic?: boolean;
  platform?: string;
  field_data?: { name?: string; values?: unknown[] }[];
};
type Listed<T> = {
  data?: T[];
  paging?: { cursors?: { after?: string }; next?: string };
  error?: { message?: string; code?: number };
};
const TRAITS: Record<string, string> = {
  email: "email",
  work_email: "email",
  phone_number: "phone",
  work_phone_number: "phone",
  first_name: "firstName",
  last_name: "lastName",
  company_name: "company",
};

function refusal(e: { message?: string; code?: number } | undefined, status: number): string {
  const said = e?.message ?? `HTTP ${status}`;
  if (e?.code === 190)
    return `Meta no longer accepts this access token. Make a new one and connect again. Meta says: ${said}`;
  if (e?.code === 10 || (e?.code !== undefined && e.code >= 200 && e.code < 300))
    return `This token can't read the Page's leads. Give it leads_retrieval and the Page. Meta says: ${said}`;
  if (e?.code === 4 || e?.code === 17 || e?.code === 32 || e?.code === 613)
    return "Meta asked to slow down. The next read tries again";
  return `Meta answered: ${said}`;
}

export const metaLeadForms = defineSource({
  name: "meta-lead-forms",
  title: "Meta lead forms",
  kind: "pull",
  about: "Adds each person who sends the form in your Facebook or Instagram ad, with its campaign",
  settings,
  secrets: ["accessToken"],
  guide: [
    "In Meta Business settings, open Users, then System users, and add one. Give it your Page and your ad account.",
    "Choose Generate token for it, pick your app, and tick leads_retrieval, pages_show_list, pages_read_engagement, pages_manage_ads and ads_management. Copy the token.",
    "If your business limits who sees leads, open Integrations, Leads access, and add the system user there.",
    "New leads are read every five minutes, from now on.",
  ],
  async *pull({ cursor, start, settings: s, secrets, fetch }) {
    const token = secrets["accessToken"];
    if (!token) throw new Error("no Meta access token saved");
    const get = async <T>(path: string, query: Record<string, string>, as = token): Promise<T> => {
      const res = await fetch(`${GRAPH}/${path}?${new URLSearchParams({ ...query, access_token: as })}`);
      const body = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number } };
      if (!res.ok || body.error) throw new Error(refusal(body.error, res.status));
      return body;
    };
    async function* all<T>(path: string, query: Record<string, string>, as: string): AsyncGenerator<T[]> {
      for (let after: string | undefined; ;) {
        const page = await get<Listed<T>>(path, { ...query, limit: "100", ...(after && { after }) }, as);
        if (page.data?.length) yield page.data;
        after = page.paging?.next ? page.paging.cursors?.after : undefined;
        if (!after) return;
      }
    }
    // A Page's forms are read with the Page's own token, which the system user's gives.
    const own = (await get<{ access_token?: string }>(s.pageId, { fields: "access_token" })).access_token ?? token;
    const from = (cursor as { since?: number } | null)?.since ?? start.getTime();
    let newest = from;
    for await (const forms of all<{ id: string; name?: string }>(
      `${s.pageId}/leadgen_forms`,
      { fields: "id,name" },
      own,
    ))
      for (const form of forms) {
        const query = {
          fields: "id,created_time,ad_id,campaign_id,campaign_name,is_organic,platform,field_data",
          filtering: JSON.stringify([
            { field: "time_created", operator: "GREATER_THAN", value: Math.floor((from - MARGIN) / 1000) },
          ]),
        };
        for await (const leads of all<Lead>(`${form.id}/leads`, query, own)) {
          const rejected: { reason: string; sample: string }[] = [];
          const events: SourceEvent[] = [];
          for (const l of leads) {
            const at = Date.parse((l.created_time ?? "").replace(/([+-]\d\d)(\d\d)$/, "$1:$2"));
            if (!l.id || Number.isNaN(at) || at < start.getTime()) continue;
            newest = Math.max(newest, at);
            const event = leadOf(l.id, l, at, form.name, s);
            if (event) events.push(event);
            else rejected.push({ reason: "a lead with no email or phone", sample: JSON.stringify({ id: l.id }) });
          }
          // Kept at the end, as each form has leads of its own from the same hours.
          yield { events, rejected, cursor: { since: from } };
        }
      }
    yield { events: [], rejected: [], cursor: { since: newest } };
  },
});

function leadOf(
  id: string,
  l: Lead,
  at: number,
  form: string | undefined,
  s: z.infer<typeof settings>,
): SourceEvent | undefined {
  const traits: Record<string, string> = {};
  for (const f of l.field_data ?? []) {
    const [as, v] = [TRAITS[f.name ?? ""], text(f.values?.[0])];
    if (as && v) traits[as] ??= v;
    if (f.name === "full_name" && v) {
      traits["firstName"] ??= v.split(" ")[0]!;
      const rest = v.split(" ").slice(1).join(" ");
      if (rest) traits["lastName"] ??= rest;
    }
  }
  if (!traits["email"] && !traits["phone"]) return undefined;
  const timestamp = new Date(at).toISOString();
  return {
    type: "track",
    event: s.event,
    dedupKey: id,
    timestamp,
    ...(s.told && { consent: [{ purpose: "marketing", granted: true, at: timestamp }] }),
    properties: { form: form ?? "Meta lead form" },
    context: {
      traits,
      // Its later wins go back to Meta under this id.
      externalIds: [{ type: "meta_lead_id", id }],
      arrived: true,
      campaign: {
        source: l.platform === "ig" ? "instagram" : "facebook",
        medium: l.is_organic ? "social" : "paid_social",
        ...(l.campaign_name && { name: l.campaign_name }),
        ...(l.campaign_id && { id: l.campaign_id }),
      },
    },
  };
}
