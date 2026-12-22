import { createHash } from "node:crypto";
import { z } from "zod";
import { body, defineAudience } from "@fluxwren/plugin-kit/engagement";

// TikTok customer file audiences. Paths and request fields are from TikTok's Business API SDK, read
// 2026-12-21. Its docs did not load, so the response fields (file_path, custom_audience_id), the
// EMAIL_SHA256 type and the file format are unverified (prd/research.md).
const API = "https://business-api.tiktok.com/open_api/v1.3";

type Settings = { advertiserId: string; accessToken: string };
const settings: z.ZodType<Settings> = z.object({
  advertiserId: z.string().regex(/^\d{5,25}$/, "the advertiser id, digits only").meta({ title: "Advertiser id", description: "In TikTok Ads Manager, under the account name. Digits only." }),
  accessToken: z.string().min(20).meta({ title: "Access token", description: "A Business API token with audience management for the advertiser." }),
});

// TikTok answers 200 with a code. Anything but 0 is an error.
async function call(path: string, init: RequestInit, s: Settings, fetcher: typeof fetch): Promise<any> {
  const res = await fetcher(`${API}/${path}`, { ...init, headers: { "access-token": s.accessToken, ...(init.headers as Record<string, string> | undefined) } });
  const b = await body(res);
  if (!res.ok || (b?.code !== undefined && b.code !== 0)) throw new Error(`TikTok: ${b?.message ?? `HTTP ${res.status}`}`);
  return b?.data ?? {};
}
const json = (v: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(v) });

export const tiktokAudiences = defineAudience<Settings>({
  name: "tiktok-audiences",
  title: "TikTok custom audiences",
  settings,
  secrets: ["accessToken"],
  guide: [
    "In the TikTok API for Business portal, make an app with audience management, and authorise it for your advertiser.",
    "Paste its access token and the advertiser id here. TikTok refuses a list under 1,000 people.",
  ],
  async check(s, ctx) {
    await call(`dmp/custom_audience/list/?advertiser_id=${s.advertiserId}&page_size=1`, {}, s, ctx.fetch);
    return { ok: true, message: `Connected to the advertiser ${s.advertiserId}` };
  },
  audience: {
    // TikTok takes files, so each sync replaces the whole list (D25).
    mode: "replace",
    batchSize: 1_000_000,
    keys: [{ type: "email", kind: "email" }],
    async replace(list, name, members, s, ctx) {
      const file = `${[...new Set(members.flatMap((m) => m.email ?? []))].join("\n")}\n`;
      const upload = new FormData();
      upload.set("advertiser_id", s.advertiserId);
      upload.set("calculate_type", "EMAIL_SHA256");
      upload.set("file_signature", createHash("md5").update(file).digest("hex"));
      upload.set("file", new Blob([file], { type: "text/plain" }), "audience.txt");
      const { file_path } = await call("dmp/custom_audience/file/upload/", { method: "POST", body: upload }, s, ctx.fetch);
      if (list) {
        await call("dmp/custom_audience/update/", json({ advertiser_id: s.advertiserId, custom_audience_id: list, action: "REPLACE", file_paths: [file_path] }), s, ctx.fetch);
        return list;
      }
      const made = await call("dmp/custom_audience/create/", json({ advertiser_id: s.advertiserId, custom_audience_name: name.slice(0, 128), calculate_type: "EMAIL_SHA256", file_paths: [file_path] }), s, ctx.fetch);
      return String(made.custom_audience_id);
    },
    async status(list, s, ctx) {
      const d = await call(`dmp/custom_audience/get/?advertiser_id=${s.advertiserId}&custom_audience_ids=${encodeURIComponent(JSON.stringify([list]))}`, {}, s, ctx.fetch);
      const a = d?.list?.[0]?.audience_details ?? d?.list?.[0] ?? {};
      return {
        status: a.is_valid === false ? "not valid" : a.is_valid === true ? "valid" : "unknown",
        ...(typeof a.cover_num === "number" ? { size: a.cover_num.toLocaleString("en") } : {}),
        detail: a,
      };
    },
  },
});
