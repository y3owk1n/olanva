import { z } from "zod";
import type { Member } from "@olanva/plugin-kit";
import { body, defineAudience } from "@olanva/plugin-kit/engagement";

// Meta custom audiences from a customer list (prd/research.md, Audience sync). Built from Meta's
// docs read 2026-12-21. Not verified against a live ad account.
const GRAPH = "https://graph.facebook.com/v27.0";

type Settings = { adAccountId: string; accessToken: string };
const settings: z.ZodType<Settings> = z.object({
  adAccountId: z
    .string()
    .transform((v) => v.trim().replace(/^act_/, ""))
    .pipe(z.string().regex(/^\d{5,20}$/, "the ad account id, digits only"))
    .meta({ title: "Ad account id", description: "In Ads Manager, the number by the account name. Without act_." }),
  accessToken: z
    .string()
    .min(20)
    .meta({ title: "Access token", description: "A system user's token with ads_management on the ad account." }),
});

// Meta's error, with the fix for terms not accepted (code 200, subcode 1870090).
async function graph(url: string, init: RequestInit, s: Settings, fetcher: typeof fetch): Promise<any> {
  const res = await fetcher(url, init);
  const b = await body(res);
  if (res.ok && !b?.error) return b;
  const e = b?.error ?? {};
  if (e.error_subcode === 1870090 || e.error_subcode === 1870034)
    throw new Error(
      `Meta's Custom Audience terms are not accepted for this ad account. Accept them at https://business.facebook.com/ads/manage/customaudiences/tos/?act=${s.adAccountId}`,
    );
  throw new Error(`Meta: ${e.error_user_msg ?? e.message ?? `HTTP ${res.status}`}`);
}

const form = (s: Settings, fields: Record<string, unknown>) =>
  new URLSearchParams({
    ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)])),
    access_token: s.accessToken,
  });

// One row per email or phone, side by side, empty where a member has fewer of one kind.
export function metaPayload(members: Member[]) {
  const data: string[][] = [];
  for (const m of members) {
    const e = m.email ?? [];
    const p = m.phone ?? [];
    for (let i = 0; i < Math.max(e.length, p.length); i++) data.push([e[i] ?? "", p[i] ?? ""]);
  }
  return { schema: ["EMAIL", "PHONE"], data };
}

// Meta takes at most 10,000 rows a request, and a member may have several emails or phones.
const ROWS = 10_000;
const parts = (members: Member[]) => {
  const { schema, data } = metaPayload(members);
  return Array.from({ length: Math.ceil(data.length / ROWS) }, (_, i) => ({
    schema,
    data: data.slice(i * ROWS, i * ROWS + ROWS),
  }));
};

let session = 0;
// A session per add, its requests numbered in order. Unique within the account.
const nextSession = () => Date.now() * 1000 + (session++ % 1000);

export const metaAudiences = defineAudience<Settings>({
  name: "meta-audiences",
  title: "Meta custom audiences",
  settings,
  secrets: ["accessToken"],
  guide: [
    "In Business Settings, under Users, System users, make a system user with the ad account as an asset and full control.",
    "Generate a token for it with ads_management. Paste it here with the ad account id.",
    "Someone with a role on the ad account must accept Meta's Custom Audience terms once. Check connection says if they have not.",
  ],
  async check(s, ctx) {
    const b = await graph(
      `${GRAPH}/act_${s.adAccountId}?fields=name,tos_accepted&access_token=${encodeURIComponent(s.accessToken)}`,
      {},
      s,
      ctx.fetch,
    );
    if (b?.tos_accepted?.custom_audience_tos !== 1)
      return {
        ok: false,
        message: `Reached ${b?.name ?? "the ad account"}, but its Custom Audience terms are not accepted. Accept them at https://business.facebook.com/ads/manage/customaudiences/tos/?act=${s.adAccountId}`,
      };
    return { ok: true, message: `Connected to the ad account ${b?.name ?? s.adAccountId}` };
  },
  audience: {
    mode: "delta",
    batchSize: 10_000,
    keys: [
      { type: "email", kind: "email" },
      { type: "phone", kind: "phone_digits" },
    ],
    async create(name, s, ctx) {
      let url: string | undefined =
        `${GRAPH}/act_${s.adAccountId}/customaudiences?fields=id,name,subtype&limit=500&access_token=${encodeURIComponent(s.accessToken)}`;
      while (url) {
        const page: any = await graph(url, {}, s, ctx.fetch);
        const hit = (page?.data ?? []).find((a: any) => a.name === name && a.subtype === "CUSTOM");
        if (hit) return String(hit.id);
        url = page?.paging?.next;
      }
      const made = await graph(
        `${GRAPH}/act_${s.adAccountId}/customaudiences`,
        {
          method: "POST",
          body: form(s, {
            name,
            subtype: "CUSTOM",
            customer_file_source: "USER_PROVIDED_ONLY",
            description: "Synced by Olanva",
          }),
        },
        s,
        ctx.fetch,
      );
      return String(made.id);
    },
    async add(list, members, s, ctx) {
      const id = nextSession();
      const all = parts(members);
      let skipped = 0;
      for (const [i, payload] of all.entries()) {
        const r = await graph(
          `${GRAPH}/${list}/users`,
          {
            method: "POST",
            body: form(s, {
              payload,
              session: { session_id: id, batch_seq: i + 1, last_batch_flag: i === all.length - 1 },
            }),
          },
          s,
          ctx.fetch,
        );
        skipped += Number(r?.num_invalid_entries ?? 0);
      }
      return { skipped };
    },
    async remove(list, members, s, ctx) {
      for (const payload of parts(members))
        await graph(`${GRAPH}/${list}/users`, { method: "DELETE", body: form(s, { payload }) }, s, ctx.fetch);
    },
    async status(list, s, ctx) {
      const b = await graph(
        `${GRAPH}/${list}?fields=name,approximate_count_lower_bound,approximate_count_upper_bound,operation_status,delivery_status&access_token=${encodeURIComponent(s.accessToken)}`,
        {},
        s,
        ctx.fetch,
      );
      const lo = b?.approximate_count_lower_bound;
      const hi = b?.approximate_count_upper_bound;
      return {
        status: b?.operation_status?.description ?? b?.delivery_status?.description ?? "unknown",
        ...(typeof lo === "number" && lo >= 0
          ? { size: hi > lo ? `${lo.toLocaleString("en")} to ${hi.toLocaleString("en")}` : lo.toLocaleString("en") }
          : {}),
        detail: { operation_status: b?.operation_status, delivery_status: b?.delivery_status },
      };
    },
  },
});
