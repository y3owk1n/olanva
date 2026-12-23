import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { allowed, body, defineAudience, flag, oneByOne, traitsSetting } from "@olanva/plugin-kit/engagement";

// Dittofeed (self-hosted), keyed by user id, with each audience as a true or false trait that a
// Dittofeed trait segment uses (D29). Manual segments only append or replace, so they are not
// used. From Dittofeed's docs and source at v0.23.0, read 2026-12-21
// (prd/research/engagement-mailchimp-brevo-dittofeed.md). Not verified against a live install.
// Identify makes a user Dittofeed did not have, so no email or phone goes with it: a user the
// sync made has no address to be messaged at.

type Settings = { host: string; writeKey: string; adminKey: string; workspaceId: string; traits: string[] };
const settings: z.ZodType<Settings> = z.object({
  host: z.url({ protocol: /^https?$/ }).meta({
    title: "Dittofeed URL",
    description: "Where your Dittofeed API answers, such as https://dittofeed.example.com",
  }),
  writeKey: z
    .string()
    .regex(/^Basic \S+$/, "the write key as Dittofeed shows it, starting Basic")
    .meta({ title: "Write key" }),
  adminKey: z
    .string()
    .regex(/^[0-9a-f]{64}$/, "an admin API key, 64 hex characters")
    .meta({ title: "Admin API key", description: "Used to delete people on an erasure." }),
  workspaceId: z.uuid().meta({ title: "Workspace ID" }),
  traits: traitsSetting,
});
// Contact addresses and identity, so a user the sync makes cannot be messaged.
const RESERVED = ["email", "phone", "userid", "anonymousid"];

const base = (s: Settings) => s.host.replace(/\/+$/, "");

async function call(
  path: string,
  init: { method?: string; json?: unknown; admin?: boolean },
  s: Settings,
  fetcher: typeof fetch,
): Promise<any> {
  const res = await fetcher(`${base(s)}${path}`, {
    method: init.method ?? "GET",
    headers: { authorization: init.admin ? `Bearer ${s.adminKey}` : s.writeKey, "content-type": "application/json" },
    ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
  });
  const b = await body(res);
  if (!res.ok) throw new Error(`Dittofeed: ${b?.message ?? `HTTP ${res.status}`}`);
  return b;
}

// Our event id where it is a UUID, else one made from it, the same each time.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uuidOf(id: string): string {
  if (UUID.test(id)) return id;
  const h = createHash("sha256").update(id).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const identify = (userId: string, traits: Record<string, unknown>) => ({
  type: "identify",
  messageId: randomUUID(),
  userId,
  traits,
});

export const dittofeed = defineAudience<Settings>({
  name: "dittofeed",
  title: "Dittofeed",
  category: "messaging",
  settings,
  secrets: ["writeKey", "adminKey"],
  guide: [
    "In Dittofeed, under Settings, copy the write key, create an admin API key, and note the workspace ID.",
    "Each audience sets a true or false trait named after it, such as ol_repeat_buyers, on the user with the same user ID. Build a Dittofeed segment on that trait to use it.",
    "Events you choose go to users by your user id, as track events of the same name.",
  ],
  // The write key on an empty batch, then the admin key on the segment list.
  async check(s, ctx) {
    await call("/api/public/apps/batch", { method: "POST", json: { batch: [] } }, s, ctx.fetch);
    await call(`/api/admin/segments/?workspaceId=${s.workspaceId}`, { admin: true }, s, ctx.fetch);
    return { ok: true, message: `Connected to Dittofeed at ${new URL(s.host).host}` };
  },
  audience: {
    mode: "delta",
    batchSize: 500,
    keys: [{ type: "user_id", kind: "id" }],
    plain: true,
    traits: (s) => s.traits,
    async create(name) {
      return flag(name);
    },
    async add(list, members, s, ctx) {
      const batch = members.flatMap((m) =>
        (m.user_id ?? []).map((id) => identify(id, { ...allowed(m.traits, RESERVED), [list]: true })),
      );
      if (batch.length) await call("/api/public/apps/batch", { method: "POST", json: { batch } }, s, ctx.fetch);
    },
    async remove(list, members, s, ctx) {
      const batch = members.flatMap((m) => (m.user_id ?? []).map((id) => identify(id, { [list]: false })));
      if (batch.length) await call("/api/public/apps/batch", { method: "POST", json: { batch } }, s, ctx.fetch);
    },
  },
  // Deletes the users' events, traits and segment memberships.
  // B213: a track call by user id, deduped by our event id. A user it makes has no address.
  events: {
    batchSize: 50,
    skip: (e) => (e.userId ? undefined : "no user id. Dittofeed knows people by user id"),
    map: (e) => ({
      type: "track",
      messageId: uuidOf(e.id),
      userId: e.userId,
      event: e.name,
      timestamp: e.at,
      properties: e.properties,
    }),
    send: (payloads, s, ctx) =>
      oneByOne(payloads, ctx, (p) =>
        ctx.fetch(`${base(s)}/api/public/apps/track`, {
          method: "POST",
          headers: { authorization: s.writeKey, "content-type": "application/json" },
          body: JSON.stringify(p),
          ...(ctx.signal && { signal: ctx.signal }),
        }),
      ),
  },
  async erase(people, s, ctx) {
    const userIds = [...new Set(people.filter((p) => p.type === "user_id" && p.value).map((p) => p.value))];
    if (userIds.length)
      await call(
        "/api/admin/users/",
        { method: "DELETE", admin: true, json: { workspaceId: s.workspaceId, userIds } },
        s,
        ctx.fetch,
      );
    return { status: "confirmed", message: userIds.length ? "deleted from Dittofeed" : "no user ID to delete by" };
  },
});
