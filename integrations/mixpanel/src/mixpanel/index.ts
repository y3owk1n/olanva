import { z } from "zod";
import { defineDestination, resultFromResponse, type Issue, type Result, type SendContext } from "@olanva/plugin-kit";
import {
  mapMixpanel,
  type MixpanelEvent,
  type MixpanelPayload,
  type MixpanelProfile,
  type MixpanelSettings,
} from "./map.js";

const settings: z.ZodType<MixpanelSettings> = z.object({
  // https://api-eu.mixpanel.com or https://api-in.mixpanel.com for EU or India projects.
  host: z.url().default("https://api.mixpanel.com").meta({
    title: "Host",
    description: "https://api-eu.mixpanel.com or https://api-in.mixpanel.com for EU or India projects.",
  }),
  // The project token. Mixpanel sends it from browsers, so it is a setting, not a secret.
  token: z.string().min(1).meta({ title: "Project token", description: "In Mixpanel under Project settings." }),
  // Mixpanel's docs name no page view event. This is the name its JS library uses, not verified.
  pageEventName: z
    .string()
    .min(1)
    .default("$mp_web_page_view")
    .meta({ title: "Page view event", description: "The event name page views arrive as." }),
  gdprToken: z.string().min(1).optional().meta({
    title: "GDPR API token",
    description:
      "Optional. An OAuth token for Mixpanel's GDPR API, so an erasure here deletes the person in Mixpanel too.",
  }),
});

// The GDPR API's host for an ingestion host (prd/research.md): mixpanel.com, eu. or in.
const gdprHost = (host: string) =>
  host.includes("api-eu.")
    ? "https://eu.mixpanel.com"
    : host.includes("api-in.")
      ? "https://in.mixpanel.com"
      : "https://mixpanel.com";
const DONE = new Set(["SUCCESS"]);
const FAILED = new Set(["FAILURE", "REVOKED", "NOT_FOUND", "UNKNOWN"]);

const isProfile = (p: MixpanelPayload): p is MixpanelProfile => "$engage" in p;

// Not verified against a live Mixpanel project. Built from the docs read 2026-12-21.
export const mixpanel = defineDestination<MixpanelSettings>({
  name: "mixpanel",
  title: "Mixpanel",
  category: "analytics",
  settings,
  secrets: ["gdprToken"],
  defaultPath: "server",
  map: mapMixpanel,
  match: { clickIds: [], cookies: [], profile: { ids: ["user_id", "anonymous_id"] } },
  // A deletion task for the person's distinct ids, as this module sends them. Mixpanel takes up
  // to 30 days. From the GDPR API overview, not verified against a live project.
  async erase(ids, s, ctx) {
    if (!s.gdprToken)
      return { status: "failed", message: "add a GDPR API token to the Mixpanel connection, then erase again" };
    const distinct = [
      ...ids.filter((i) => i.type === "user_id").map((i) => i.value), // A sale from a connected app went by the profile when the person had no other id (B210).
      ...ids.filter((i) => i.type === "anonymous_id" || i.type === "profile").map((i) => `$device:${i.value}`),
    ].slice(0, 1999);
    if (distinct.length === 0)
      return { status: "confirmed", message: "holds nothing for this person, who had no user or anonymous id" };
    const res = await ctx.fetch(
      `${gdprHost(s.host)}/api/app/data-deletions/v3.0/?token=${encodeURIComponent(s.token)}`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${s.gdprToken}`, "content-type": "application/json" },
        body: JSON.stringify({ distinct_ids: distinct, compliance_type: "GDPR" }),
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      },
    );
    const body = (await res.json().catch(() => ({}))) as {
      results?: { tracking_id?: string | number }[];
      error?: string;
    };
    const ref = body.results?.[0]?.tracking_id;
    if (!res.ok || ref === undefined)
      return { status: "failed", message: `Mixpanel answered ${res.status}${body.error ? `: ${body.error}` : ""}` };
    return { status: "requested", ref: String(ref), message: `task ${ref}` };
  },
  async erasureStatus(ref, s, ctx) {
    const res = await ctx.fetch(
      `${gdprHost(s.host)}/api/app/data-deletions/v3.0/${encodeURIComponent(ref)}?token=${encodeURIComponent(s.token)}`,
      {
        headers: { authorization: `Bearer ${s.gdprToken ?? ""}` },
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      },
    );
    const status = ((await res.json().catch(() => ({}))) as { results?: { status?: string } }).results?.status ?? "";
    if (DONE.has(status)) return { status: "confirmed", ref, message: `task ${ref} done` };
    if (FAILED.has(status)) return { status: "failed", ref, message: `task ${ref} ended ${status}` };
    return { status: "requested", ref, message: `task ${ref} ${status ? status.toLowerCase() : "not answered"}` };
  },
  validate(payload) {
    const p = payload as MixpanelPayload;
    const issues: Issue[] = [];
    if (isProfile(p)) {
      if (!p.$engage.$distinct_id) issues.push({ field: "$distinct_id", message: "a user id" });
      return issues;
    }
    if (!p.event) issues.push({ field: "event", message: "an event name" });
    if (!/^[A-Za-z0-9-]{1,36}$/.test(p.properties.$insert_id))
      issues.push({ field: "properties.$insert_id", message: "at most 36 letters, digits or -" });
    if (Object.keys(p.properties).length >= 255)
      issues.push({ field: "properties", message: "fewer than 255 properties" });
    return issues;
  },
  // /import takes any time after 1971. This is the window we keep for replay.
  maxEventAgeMs: 5 * 365 * 86_400_000,
  sentLabel: "accepted by Mixpanel",
  errors: [
    {
      match: /does not reside in this region/i,
      field: "host",
      fix: "Set host to https://api-eu.mixpanel.com or https://api-in.mixpanel.com for an EU or India project.",
    },
    { match: /token/i, field: "token", fix: "Check the project token under Project settings in Mixpanel." },
  ],
  browser: true,
  csp: (s) => ({ "connect-src": [new URL(s.host).host] }),
  server: {
    // Mixpanel takes 2000 events and 10 MB a request.
    batchSize: 1000,
    async send(payloads, s, ctx) {
      const results: Result[] = new Array(payloads.length);
      const events: number[] = [];
      const profiles: number[] = [];
      (payloads as MixpanelPayload[]).forEach((p, i) => (isProfile(p) ? profiles : events).push(i));
      const base = s.host.replace(/\/$/, "");
      if (events.length) {
        const rs = await importEvents(
          base,
          s.token,
          events.map((i) => payloads[i] as MixpanelEvent),
          ctx,
        );
        events.forEach((i, j) => (results[i] = rs[j]!));
      }
      if (profiles.length) {
        const r = await engage(
          base,
          s.token,
          profiles.map((i) => payloads[i] as MixpanelProfile),
          ctx,
        );
        for (const i of profiles) results[i] = r;
      }
      return results;
    },
  },
});

async function call(url: string, init: RequestInit, ctx: SendContext): Promise<Response | Result> {
  try {
    return await ctx.fetch(url, { ...init, ...(ctx.signal ? { signal: ctx.signal } : {}) });
  } catch (err) {
    return { ok: false, retryable: true, error: { message: `could not reach Mixpanel: ${String(err)}` } };
  }
}

// Mixpanel takes an event with no IP address for one from where the request came, which is this server.
const placed = (e: MixpanelEvent) => (e.properties["ip"] ? e : { ...e, properties: { ...e.properties, ip: "0" } });

// strict=1 names each failed record by index, and the rest are kept.
async function importEvents(base: string, token: string, events: MixpanelEvent[], ctx: SendContext): Promise<Result[]> {
  const res = await call(
    `${base}/import?strict=1`,
    {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Basic ${btoa(`${token}:`)}` },
      body: JSON.stringify(events.map(placed)),
    },
    ctx,
  );
  if (!(res instanceof Response)) return events.map(() => res);
  if (res.status === 400) {
    const body = (await res
      .clone()
      .json()
      .catch(() => undefined)) as
      | { failed_records?: { index: number; field?: string; message?: string }[] }
      | undefined;
    if (body?.failed_records) {
      const failed = new Map(body.failed_records.map((f) => [f.index, f]));
      return events.map((_, i) => {
        const f = failed.get(i);
        return f
          ? {
              ok: false,
              retryable: false,
              error: {
                message: f.message ?? "failed validation",
                ...(f.field ? { field: f.field } : {}),
                status: 400,
                body: f,
              },
            }
          : { ok: true, response: { status: 400, partial: true } };
      });
    }
  }
  const r = await resultFromResponse(res, ctx.now);
  return events.map(() => r);
}

// /engage answers 200 even when it drops the update, so verbose=1 says which.
async function engage(base: string, token: string, profiles: MixpanelProfile[], ctx: SendContext): Promise<Result> {
  const body = profiles.map((p) => ({
    $token: token,
    $distinct_id: p.$engage.$distinct_id,
    $set: p.$engage.$set,
    $ip: "0",
  }));
  const res = await call(
    `${base}/engage?verbose=1`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    ctx,
  );
  if (!(res instanceof Response)) return res;
  const r = await resultFromResponse(res, ctx.now);
  if (!r.ok) return r;
  const v = (r.response as { body?: { status?: number; error?: string } }).body;
  return v?.status === 0
    ? {
        ok: false,
        retryable: false,
        error: { message: v.error ?? "Mixpanel did not accept the profile update", body: v },
      }
    : r;
}

export const fixtures = [
  {
    name: "a track event carries time in ms, the insert id and both ids",
    settings: { token: "tok" },
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
      anonymousId: "a1",
      userId: "u1",
      timestamp: "2026-12-01T10:00:00.000Z",
      properties: { total: 42 },
    },
    expected: {
      event: "Order Completed",
      properties: {
        total: 42,
        time: 1796119200000,
        distinct_id: "u1",
        $insert_id: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
        $device_id: "a1",
        $user_id: "u1",
        mp_lib: "olanva",
      },
    },
  },
  {
    name: "an anonymous page view uses the device id and the received time",
    settings: { token: "tok" },
    event: {
      type: "page",
      messageId: "not/an_insert id",
      anonymousId: "a1",
      receivedAt: "2026-12-01T10:00:01.000Z",
      properties: { url: "https://shop.example/", title: "Home" },
    },
    expected: {
      event: "$mp_web_page_view",
      properties: {
        url: "https://shop.example/",
        title: "Home",
        $current_url: "https://shop.example/",
        current_page_title: "Home",
        time: 1796119201000,
        distinct_id: "$device:a1",
        $insert_id: "cfa55ac3-5585-51d3-bf73-8c4b79e9c361",
        $device_id: "a1",
        mp_lib: "olanva",
      },
    },
  },
  {
    name: "identify sets the profile",
    settings: { token: "tok" },
    event: {
      type: "identify",
      messageId: "m3",
      anonymousId: "a1",
      userId: "u1",
      traits: { email: "ann@shop.example", firstName: "Ann", plan: "pro" },
    },
    expected: {
      $engage: { $distinct_id: "u1", $set: { $email: "ann@shop.example", $first_name: "Ann", plan: "pro" } },
    },
  },
  {
    name: "B369 an event says which campaign, site and browser its visit came by",
    settings: { token: "tok" },
    event: {
      type: "track",
      event: "Lead Created",
      messageId: "m-4",
      anonymousId: "a1",
      timestamp: "2026-12-01T10:00:00.000Z",
      context: {
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 Version/19.0 Mobile/15E148 Safari/604.1",
        campaign: { source: "google", medium: "cpc", name: "Spring" },
        page: { url: "https://shop.example/", referrer: "https://www.google.com/" },
      },
    },
    expected: {
      event: "Lead Created",
      properties: {
        utm_source: "google",
        utm_medium: "cpc",
        utm_campaign: "Spring",
        $referrer: "https://www.google.com/",
        $referring_domain: "www.google.com",
        $browser: "Mobile Safari",
        $os: "iOS",
        time: 1796119200000,
        distinct_id: "$device:a1",
        $insert_id: "m-4",
        $device_id: "a1",
        mp_lib: "olanva",
      },
    },
  },
];
