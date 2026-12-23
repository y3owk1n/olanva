import { z } from "zod";
import { defineDestination, resultFromResponse, type Issue, type Result } from "@olanva/plugin-kit";
import { mapPostHog, type PostHogEvent, type PostHogSettings } from "./map.js";

const bytes = (s: string) => new TextEncoder().encode(s).length;

const settings: z.ZodType<PostHogSettings> = z.object({
  // https://eu.i.posthog.com for EU Cloud, or your own host.
  host: z
    .url()
    .default("https://us.i.posthog.com")
    .meta({ title: "Host", description: "https://eu.i.posthog.com for EU Cloud, or your own PostHog address." }),
  // The project API key (phc_...). PostHog treats it as public, so it is a setting, not a secret.
  apiKey: z
    .string()
    .min(1)
    .meta({ title: "Project API key", description: "Starts with phc_. In PostHog under Project settings." }),
  groupType: z
    .string()
    .min(1)
    .max(400)
    .default("company")
    .meta({ title: "Group type", description: "The PostHog group type that group calls set." }),
  projectId: z
    .string()
    .regex(/^\d+$/)
    .optional()
    .meta({ title: "Project id", description: "Optional, for erasure. The number in your PostHog project's address." }),
  personalApiKey: z.string().min(1).optional().meta({
    title: "Personal API key",
    description: "Optional, for erasure. Starts with phx_, with the person write scope.",
  }),
});

// The private API's host: us.posthog.com for us.i.posthog.com, eu. likewise, else your own.
const apiHost = (host: string) => host.replace(/\/$/, "").replace(".i.posthog.com", ".posthog.com");

// Not verified against a live PostHog project. Built from the capture docs read 2026-12-21.
export const posthog = defineDestination<PostHogSettings>({
  name: "posthog",
  title: "PostHog",
  category: "analytics",
  settings,
  secrets: ["personalApiKey"],
  defaultPath: "server",
  map: mapPostHog,
  match: { clickIds: [], cookies: [], profile: { ids: ["user_id", "anonymous_id"] } },
  // Each person with one of the distinct ids this module sends, deleted with their events.
  // PostHog removes the person at once and the events later (prd/research.md).
  async erase(ids, s, ctx) {
    if (!s.personalApiKey || !s.projectId)
      return {
        status: "failed",
        message: "add the project id and a personal API key to the PostHog connection, then erase again",
      };
    const base = `${apiHost(s.host)}/api/projects/${s.projectId}/persons`;
    const auth = { authorization: `Bearer ${s.personalApiKey}` };
    const opt = ctx.signal ? { signal: ctx.signal } : {};
    const people = new Set<string>();
    for (const id of ids.filter((i) => i.type === "user_id" || i.type === "anonymous_id" || i.type === "profile")) {
      const res = await ctx.fetch(`${base}/?distinct_id=${encodeURIComponent(id.value)}`, { headers: auth, ...opt });
      if (!res.ok) return { status: "failed", message: `PostHog answered ${res.status} finding the person` };
      for (const p of ((await res.json()) as { results?: { id: string }[] }).results ?? []) people.add(p.id);
    }
    if (people.size === 0) return { status: "confirmed", message: "holds no person for these ids" };
    for (const uuid of people) {
      const res = await ctx.fetch(`${base}/${uuid}/?delete_events=true`, { method: "DELETE", headers: auth, ...opt });
      if (!res.ok) return { status: "failed", message: `PostHog answered ${res.status} deleting person ${uuid}` };
    }
    return { status: "requested", ref: [...people].join(","), message: "person deleted, events queued for deletion" };
  },
  async erasureStatus(ref, s, ctx) {
    const base = `${apiHost(s.host)}/api/projects/${s.projectId ?? ""}/persons`;
    for (const uuid of ref.split(",")) {
      const res = await ctx.fetch(`${base}/deletion_status/?person_uuid=${encodeURIComponent(uuid)}`, {
        headers: { authorization: `Bearer ${s.personalApiKey ?? ""}` },
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });
      const rows = ((await res.json().catch(() => ({}))) as { results?: { status?: string }[] }).results ?? [];
      if (!res.ok || !rows.length || rows.some((r) => r.status !== "completed"))
        return { status: "requested", ref, message: "events queued for deletion" };
    }
    return { status: "confirmed", ref, message: "person and events deleted" };
  },
  validate(payload) {
    const p = payload as PostHogEvent;
    const issues: Issue[] = [];
    if (!p.event || bytes(p.event) > 200) issues.push({ field: "event", message: "an event name of 1 to 200 bytes" });
    if (!p.distinct_id || bytes(p.distinct_id) > 200)
      issues.push({ field: "distinct_id", message: "a distinct id of 1 to 200 bytes" });
    return issues;
  },
  // PostHog states no limit on event age. This is the window we keep for replay.
  maxEventAgeMs: 365 * 86_400_000,
  sentLabel: "accepted by PostHog",
  errors: [
    {
      match: /api[ _]?key|token/i,
      field: "apiKey",
      fix: "Check the project API key, which starts with phc_, under Project settings in PostHog.",
    },
  ],
  browser: true,
  csp: (s) => ({ "connect-src": [new URL(s.host).host] }),
  server: {
    // The batch body must stay under 20 MB.
    batchSize: 500,
    async send(payloads, s, ctx) {
      let result: Result;
      try {
        const res = await ctx.fetch(`${s.host.replace(/\/$/, "")}/batch/`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          // With no IP address of theirs, PostHog would put them where this server is.
          body: JSON.stringify({
            api_key: s.apiKey,
            batch: (payloads as PostHogEvent[]).map((p) =>
              p.properties["$ip"] ? p : { ...p, properties: { ...p.properties, $geoip_disable: true } },
            ),
          }),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        result = await resultFromResponse(res, ctx.now);
      } catch (err) {
        result = { ok: false, retryable: true, error: { message: `could not reach PostHog: ${String(err)}` } };
      }
      return payloads.map(() => result);
    },
  },
});

export const fixtures = [
  {
    name: "a track event keeps its id, time and properties",
    settings: { apiKey: "phc_test" },
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
      anonymousId: "a1",
      userId: "u1",
      timestamp: "2026-12-01T10:00:00.000Z",
      properties: { total: 42 },
      context: { ip: "203.0.113.9" },
    },
    expected: {
      event: "Order Completed",
      distinct_id: "u1",
      uuid: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
      timestamp: "2026-12-01T10:00:00.000Z",
      properties: { $lib: "olanva", $ip: "203.0.113.9", total: 42 },
    },
  },
  {
    name: "a page is a $pageview with the page url",
    settings: { apiKey: "phc_test" },
    event: {
      type: "page",
      messageId: "m-2",
      anonymousId: "a1",
      receivedAt: "2026-12-01T10:00:01.000Z",
      properties: { url: "https://shop.example/p/1", path: "/p/1", title: "Shoe" },
    },
    expected: {
      event: "$pageview",
      distinct_id: "a1",
      timestamp: "2026-12-01T10:00:01.000Z",
      properties: {
        $lib: "olanva",
        $process_person_profile: false,
        url: "https://shop.example/p/1",
        path: "/p/1",
        title: "Shoe",
        $current_url: "https://shop.example/p/1",
        $pathname: "/p/1",
        $referrer: undefined,
        $title: "Shoe",
      },
    },
  },
  {
    name: "identify sets person properties and links the visitor",
    settings: { apiKey: "phc_test" },
    event: {
      type: "identify",
      messageId: "m-3",
      anonymousId: "a1",
      userId: "u1",
      traits: { email: "ann@shop.example" },
    },
    expected: {
      event: "$identify",
      distinct_id: "u1",
      properties: { $lib: "olanva", $set: { email: "ann@shop.example" }, $anon_distinct_id: "a1" },
    },
  },
  {
    name: "group identifies the group with the configured type",
    settings: { apiKey: "phc_test", groupType: "account" },
    event: { type: "group", messageId: "m-4", userId: "u1", groupId: "acme", traits: { plan: "pro" } },
    expected: {
      event: "$groupidentify",
      distinct_id: "u1",
      properties: { $lib: "olanva", $group_type: "account", $group_key: "acme", $group_set: { plan: "pro" } },
    },
  },
  {
    name: "B369 an event says which campaign, click and session its visit is",
    settings: { apiKey: "phc_test" },
    event: {
      type: "track",
      event: "Lead Created",
      messageId: "m-5",
      userId: "u1",
      context: {
        session: { id: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d", startedAt: "2026-12-01T09:55:00.000Z" },
        clickIds: { gclid: "G1", oppref: "x" },
        campaign: { source: "google", name: "Spring" },
        page: { url: "https://shop.example/", referrer: "https://www.google.com/" },
      },
    },
    expected: {
      event: "Lead Created",
      distinct_id: "u1",
      properties: {
        $lib: "olanva",
        utm_source: "google",
        utm_campaign: "Spring",
        gclid: "G1",
        $host: "shop.example",
        $referrer: "https://www.google.com/",
        $referring_domain: "www.google.com",
        $session_id: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
      },
    },
  },
  {
    name: "an alias joins the earlier id to the person who is known",
    settings: { apiKey: "phc_test" },
    event: { type: "alias", messageId: "m-6", userId: "u1", previousId: "old-1" },
    expected: { event: "$create_alias", distinct_id: "u1", properties: { $lib: "olanva", alias: "old-1" } },
  },
];
