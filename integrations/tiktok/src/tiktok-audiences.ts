import { z } from "zod";
import type { Member } from "@olanva/plugin-kit";
import { body, defineAudience } from "@olanva/plugin-kit/engagement";

// TikTok custom audiences, kept person by person by its segment API, as both big vendors of this do
// (segment/mapping in Segment's action-destinations and RudderStack's transformer, read 2026-12-23). A list
// sent as a file can only be replaced whole, and TikTok refuses a file of under 1,000 people, so nobody
// could leave a small one. Not verified against a live account.
const API = "https://business-api.tiktok.com/open_api/v1.3";

type Settings = { advertiserId: string; accessToken: string };
const settings: z.ZodType<Settings> = z.object({
  advertiserId: z
    .string()
    .regex(/^\d{5,25}$/, "the advertiser id, digits only")
    .meta({ title: "Advertiser id", description: "In TikTok Ads Manager, under the account name. Digits only." }),
  accessToken: z
    .string()
    .min(20)
    .meta({ title: "Access token", description: "A Business API token with audience management for the advertiser." }),
});

// TikTok answers 200 with a code. Anything but 0 is an error.
async function call(path: string, init: RequestInit, s: Settings, fetcher: typeof fetch): Promise<any> {
  const res = await fetcher(`${API}/${path}`, {
    ...init,
    headers: { "access-token": s.accessToken, ...(init.headers as Record<string, string> | undefined) },
  });
  const b = await body(res);
  if (!res.ok || (b?.code !== undefined && b.code !== 0))
    throw new Error(`TikTok: ${b?.message ?? `HTTP ${res.status}`}`);
  return b?.data ?? {};
}
const json = (v: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(v),
});

// Each row is one person, with an empty place where they have no email or no phone.
async function mapping(
  action: "add" | "delete",
  list: string,
  members: Member[],
  s: Settings,
  fetcher: typeof fetch,
): Promise<void> {
  const cell = (id: string | undefined) => (id ? { id, audience_ids: [list] } : {});
  const rows = members.flatMap(({ email = [], phone = [] }) =>
    Array.from({ length: Math.max(email.length, phone.length) }, (_, i) => [cell(email[i]), cell(phone[i])]),
  );
  if (rows.length)
    await call(
      "segment/mapping/",
      json({ advertiser_ids: [s.advertiserId], action, id_schema: ["EMAIL_SHA256", "PHONE_SHA256"], batch_data: rows }),
      s,
      fetcher,
    );
}

export const tiktokAudiences = defineAudience<Settings>({
  name: "tiktok-audiences",
  title: "TikTok custom audiences",
  settings,
  secrets: ["accessToken"],
  guide: [
    "In the TikTok API for Business portal, make an app with audience management, and authorise it for your advertiser.",
    "Paste its access token and the advertiser id here. TikTok shows ads to a list once 1,000 of its people are on TikTok.",
  ],
  async check(s, ctx) {
    await call(`dmp/custom_audience/list/?advertiser_id=${s.advertiserId}&page_size=1`, {}, s, ctx.fetch);
    return { ok: true, message: `Connected to the advertiser ${s.advertiserId}` };
  },
  audience: {
    mode: "delta",
    batchSize: 1_000,
    keys: [
      { type: "email", kind: "email" },
      { type: "phone", kind: "phone" },
    ],
    async create(name, s, ctx) {
      for (let page = 1; ; page++) {
        const d = await call(
          `dmp/custom_audience/list/?advertiser_id=${s.advertiserId}&page=${page}&page_size=100`,
          {},
          s,
          ctx.fetch,
        );
        const hit = (d.list ?? []).find((a: { name?: string }) => a.name === name.slice(0, 128));
        if (hit) return String(hit.audience_id);
        if (page >= (d.page_info?.total_page ?? 1)) break;
      }
      const made = await call(
        "segment/audience/",
        json({ advertiser_id: s.advertiserId, custom_audience_name: name.slice(0, 128), action: "create" }),
        s,
        ctx.fetch,
      );
      if (!made.audience_id) throw new Error("TikTok made the list and didn't say its id");
      return String(made.audience_id);
    },
    add: (list, members, s, ctx) => mapping("add", list, members, s, ctx.fetch),
    remove: (list, members, s, ctx) => mapping("delete", list, members, s, ctx.fetch),
    async status(list, s, ctx) {
      const d = await call(
        `dmp/custom_audience/get/?advertiser_id=${s.advertiserId}&custom_audience_ids=${encodeURIComponent(JSON.stringify([list]))}`,
        {},
        s,
        ctx.fetch,
      );
      const a = d?.list?.[0]?.audience_details ?? d?.list?.[0] ?? {};
      return {
        status: a.is_valid === false ? "not valid" : a.is_valid === true ? "valid" : "unknown",
        ...(typeof a.cover_num === "number" ? { size: a.cover_num.toLocaleString("en") } : {}),
        detail: a,
      };
    },
  },
});
