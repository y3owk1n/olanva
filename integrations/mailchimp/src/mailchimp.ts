import { createHash } from "node:crypto";
import { z } from "zod";
import type { Member } from "@olanva/plugin-kit";
import { body, defineAudience, oneByOne, slug } from "@olanva/plugin-kit/engagement";

// Mailchimp tags in one audience, with traits as merge fields (D29). From Mailchimp's docs, read
// 2026-12-21 (prd/research/engagement-mailchimp-brevo-dittofeed.md). Not verified against a live
// account. A new person is added as transactional, which Mailchimp does not market to, and an
// existing person's status is never sent.

type Settings = { apiKey: string; audienceId: string; mergeFields: Record<string, string> };
const settings: z.ZodType<Settings> = z.object({
  apiKey: z
    .string()
    .regex(/^\w+-[a-z]+\d+$/, "a Mailchimp API key, ending in its data center such as -us21")
    .meta({ title: "API key" }),
  audienceId: z
    .string()
    .regex(/^\w+$/)
    .meta({ title: "Audience ID", description: "Under Audience, Settings, Audience name and defaults." }),
  mergeFields: z
    .record(z.string().trim().min(1).max(100), z.string().regex(/^[A-Z0-9_]{1,10}$/, "a merge tag such as FNAME"))
    .default({})
    .meta({
      title: "Merge fields",
      description:
        "A trait and the merge tag it fills, one a line, such as first_name: FNAME. Each merge field must exist in the audience.",
    }),
});

// The data center is the key's suffix. Mailchimp's own host refuses a key from another (OBSERVED).
const api = (s: Settings) => `https://${s.apiKey.split("-").pop()}.api.mailchimp.com/3.0`;
const md5 = (email: string) => createHash("md5").update(email.toLowerCase()).digest("hex");

class Refused extends Error {}

// A 400 refuses that one request, such as an address deleted permanently, and is a Refused.
async function call(
  path: string,
  init: { method?: string; json?: unknown },
  s: Settings,
  fetcher: typeof fetch,
  allow404 = false,
): Promise<any> {
  const res = await fetcher(`${api(s)}${path}`, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${s.apiKey}`, "content-type": "application/json" },
    ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
  });
  if (allow404 && res.status === 404) return null;
  const b = await body(res);
  if (!res.ok)
    throw new (res.status === 400 ? Refused : Error)(`Mailchimp: ${b?.detail ?? b?.title ?? `HTTP ${res.status}`}`);
  return b;
}

const emails = (members: Member[]) => [...new Set(members.flatMap((m) => m.email ?? []))];

export const mailchimp = defineAudience<Settings>({
  name: "mailchimp",
  title: "Mailchimp",
  category: "messaging",
  settings,
  secrets: ["apiKey"],
  guide: [
    "In Mailchimp, under Profile, Extras, API keys, create a key.",
    "Each Olanva audience becomes a tag of its name in the Mailchimp audience you choose. People new to Mailchimp are added as transactional, so no campaign reaches them until they subscribe.",
    "Events you choose go to people already in the audience, named in lower case with underscores, such as order_completed.",
  ],
  async check(s, ctx) {
    await call("/ping", {}, s, ctx.fetch);
    return { ok: true, message: `Connected to Mailchimp (${s.apiKey.split("-").pop()})` };
  },
  audience: {
    mode: "delta",
    // A tag takes 500 emails each way a call.
    batchSize: 500,
    keys: [{ type: "email", kind: "email" }],
    plain: true,
    traits: (s) => Object.keys(s.mergeFields),
    // Tag search matches a prefix, so the exact name is picked here. A tag is a static segment.
    async create(name, s, ctx) {
      const found = await call(`/lists/${s.audienceId}/tag-search?name=${encodeURIComponent(name)}`, {}, s, ctx.fetch);
      const tag = (found?.tags ?? []).find((t: any) => t.name === name);
      if (tag) return String(tag.id);
      const made = await call(
        `/lists/${s.audienceId}/segments`,
        { method: "POST", json: { name, static_segment: [] } },
        s,
        ctx.fetch,
      );
      return String(made.id);
    },
    // A tag ignores emails not in the audience, so each person is upserted first. Someone Mailchimp
    // refuses is left out, and tried again at the next sync.
    async add(list, members, s, ctx) {
      const refused: number[] = [];
      for (const [i, m] of members.entries()) {
        const merge = Object.fromEntries(
          Object.entries(s.mergeFields).flatMap(([trait, tag]) =>
            m.traits?.[trait] == null ? [] : [[tag, m.traits[trait]]],
          ),
        );
        try {
          for (const email of m.email ?? [])
            await call(
              `/lists/${s.audienceId}/members/${md5(email)}?skip_merge_validation=true`,
              {
                method: "PUT",
                json: {
                  email_address: email,
                  status_if_new: "transactional",
                  ...(Object.keys(merge).length ? { merge_fields: merge } : {}),
                },
              },
              s,
              ctx.fetch,
            );
        } catch (err) {
          if (!(err instanceof Refused)) throw err;
          refused.push(i);
        }
      }
      const taken = emails(members.filter((_, i) => !refused.includes(i)));
      if (taken.length)
        await call(
          `/lists/${s.audienceId}/segments/${list}`,
          { method: "POST", json: { members_to_add: taken } },
          s,
          ctx.fetch,
        );
      return { refused };
    },
    async remove(list, members, s, ctx) {
      await call(
        `/lists/${s.audienceId}/segments/${list}`,
        { method: "POST", json: { members_to_remove: emails(members) } },
        s,
        ctx.fetch,
      );
    },
  },
  // Permanent deletion removes the person's details for good. Someone not in the audience is done.
  // B213: an event on the audience member. Mailchimp has no event for an address that is not a
  // member, so such a person is skipped. Its event names are short and its values strings.
  events: {
    batchSize: 50,
    // It takes ten connections at once for each account, and may shut out one that opens more.
    lanes: 4,
    skip: (e) =>
      !e.email
        ? "no email to find the person in Mailchimp by"
        : slug(e.name, 30).length < 2
          ? "Mailchimp needs an event name of 2 letters or more"
          : undefined,
    map: (e) => ({
      email: e.email,
      body: {
        name: slug(e.name, 30),
        occurred_at: e.at,
        properties: Object.fromEntries(
          Object.entries(e.properties).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]),
        ),
      },
    }),
    send: (payloads, s, ctx) =>
      oneByOne(payloads, ctx, async (p) => {
        const res = await ctx.fetch(`${api(s)}/lists/${s.audienceId}/members/${md5(p.email)}/events`, {
          method: "POST",
          headers: { authorization: `Bearer ${s.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify(p.body),
          ...(ctx.signal && { signal: ctx.signal }),
        });
        if (res.status === 404) return { ok: true, skipped: "not in the Mailchimp audience" };
        // Mailchimp throttles with a 403 that says nothing, where one of its own says why.
        if (res.status === 403 && !/json/.test(res.headers.get("content-type") ?? ""))
          return {
            ok: false,
            retryable: true,
            retryAfter: new Date(ctx.now().getTime() + 60_000),
            error: { message: "Mailchimp asked to slow down", status: 403 },
          };
        return res;
      }),
  },
  async erase(people, s, ctx) {
    const list = [
      ...new Set(people.filter((p) => p.type === "email" && p.value).map((p) => p.value.trim().toLowerCase())),
    ];
    for (const email of list)
      await call(
        `/lists/${s.audienceId}/members/${md5(email)}/actions/delete-permanent`,
        { method: "POST" },
        s,
        ctx.fetch,
        true,
      );
    return {
      status: "confirmed",
      message: list.length ? "deleted permanently from the Mailchimp audience" : "no email to delete by",
    };
  },
});
