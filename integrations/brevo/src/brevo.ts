import { z } from "zod";
import type { Member } from "@olanva/plugin-kit";
import { body, defineAudience, oneByOne, slug } from "@olanva/plugin-kit/engagement";
import { resultFromResponse } from "@olanva/plugin-kit";

// Brevo lists, with traits as contact attributes (D29). From Brevo's docs, read 2026-12-21
// (prd/research/engagement-mailchimp-brevo-dittofeed.md). Not verified against a live account.
// Every call takes existing contacts only, so the sync never adds anyone Brevo could message.
const API = "https://api.brevo.com/v3";
const FOLDER = "Olanva";

type Settings = { apiKey: string; attributes: Record<string, string> };
const settings: z.ZodType<Settings> = z.object({
  apiKey: z.string().min(20).meta({ title: "API key", description: "Under SMTP and API, API keys." }),
  attributes: z
    .record(
      z.string().trim().min(1).max(100),
      z.string().regex(/^[A-Z0-9_]+$/, "an attribute name in capitals, such as FIRSTNAME"),
    )
    .default({})
    .meta({
      title: "Attributes",
      description:
        "A trait and the contact attribute it fills, one a line, such as first_name: FIRSTNAME. Each attribute must exist in Brevo.",
    }),
});

// Brevo refuses a whole call in which nobody's place changes, with "Contact already in list and/or does not
// exist". Its docs don't say so. Three production users of it handle the same words.
const NOTHING = /already in list|does not exist|not in (the )?list/i;
const changedNothing = (err: unknown) => (err as { nothing?: boolean } | undefined)?.nothing === true;

async function call(
  path: string,
  init: { method?: string; json?: unknown },
  s: Settings,
  fetcher: typeof fetch,
  allow404 = false,
): Promise<any> {
  const res = await fetcher(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: { "api-key": s.apiKey, accept: "application/json", "content-type": "application/json" },
    ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
  });
  if (allow404 && res.status === 404) return null;
  const b = await body(res);
  if (!res.ok)
    throw Object.assign(new Error(`Brevo: ${b?.message ?? `HTTP ${res.status}`}`), {
      nothing: res.status === 400 && NOTHING.test(b?.message ?? ""),
    });
  return b;
}

const emails = (members: Member[]) => [...new Set(members.flatMap((m) => m.email ?? []))];

// Every page of a list endpoint, 50 at a time, until one is short.
async function all(path: string, key: string, s: Settings, fetcher: typeof fetch): Promise<any[]> {
  const out: any[] = [];
  for (let offset = 0; ; offset += 50) {
    const page = (await call(`${path}?limit=50&offset=${offset}`, {}, s, fetcher))?.[key] ?? [];
    out.push(...page);
    if (page.length < 50) return out;
  }
}

export const brevo = defineAudience<Settings>({
  name: "brevo",
  title: "Brevo",
  category: "messaging",
  settings,
  secrets: ["apiKey"],
  guide: [
    "In Brevo, under SMTP and API, API keys, create a key. If Brevo blocks unknown IP addresses, allow this server's.",
    "Each audience becomes a Brevo list of its name, in a folder called Olanva. Only contacts already in Brevo join it.",
    "Events you choose go to contacts Brevo already has, named in lower case with underscores, such as order_completed.",
  ],
  async check(s, ctx) {
    const a = await call("/account", {}, s, ctx.fetch);
    return { ok: true, message: `Connected to the Brevo account ${a?.companyName ?? a?.email ?? ""}`.trim() };
  },
  audience: {
    mode: "delta",
    // Brevo states no limit a call, so this stays small.
    batchSize: 150,
    keys: [{ type: "email", kind: "email" }],
    plain: true,
    traits: (s) => Object.keys(s.attributes),
    // Brevo finds lists by no name, and a new list needs a folder.
    async create(name, s, ctx) {
      const found = (await all("/contacts/lists", "lists", s, ctx.fetch)).find((l) => l.name === name);
      if (found) return String(found.id);
      const folder =
        (await all("/contacts/folders", "folders", s, ctx.fetch)).find((f) => f.name === FOLDER)?.id ??
        (await call("/contacts/folders", { method: "POST", json: { name: FOLDER } }, s, ctx.fetch)).id;
      const made = await call("/contacts/lists", { method: "POST", json: { name, folderId: folder } }, s, ctx.fetch);
      return String(made.id);
    },
    // An update answers 404 for someone Brevo does not have, and makes no one. It puts them on the list too.
    async add(list, members, s, ctx) {
      const failed = new Set<string>();
      const one = async (m: Member) => {
        const attributes = Object.fromEntries(
          Object.entries(s.attributes).flatMap(([trait, name]) =>
            m.traits?.[trait] == null ? [] : [[name, m.traits[trait]]],
          ),
        );
        for (const email of m.email ?? [])
          if (
            (await call(
              `/contacts/${encodeURIComponent(email)}?identifierType=email_id`,
              {
                method: "PUT",
                json: { ...(Object.keys(attributes).length && { attributes }), listIds: [Number(list)] },
              },
              s,
              ctx.fetch,
              true,
            )) === null
          )
            failed.add(email);
      };
      if (Object.keys(s.attributes).length) for (const m of members) await one(m);
      else
        try {
          const r = await call(
            `/contacts/lists/${list}/contacts/add`,
            { method: "POST", json: { emails: emails(members) } },
            s,
            ctx.fetch,
          );
          // Its reference has it in one place and its example in the other.
          for (const e of r?.contacts?.failure ?? r?.failure ?? []) failed.add(e);
        } catch (err) {
          if (!changedNothing(err)) throw err;
          // All were on it or aren't in Brevo, and it doesn't say which.
          for (const m of members) await one(m);
        }
      return {
        refused: members.flatMap((m, i) => (m.email?.length && m.email.every((e) => failed.has(e)) ? [i] : [])),
      };
    },
    async remove(list, members, s, ctx) {
      await call(
        `/contacts/lists/${list}/contacts/remove`,
        { method: "POST", json: { emails: emails(members) } },
        s,
        ctx.fetch,
        true,
      ).catch((err) => {
        if (!changedNothing(err)) throw err;
      });
    },
  },
  // B213: only for a contact Brevo has. Its docs do not say whether an event makes one, so the
  // contact is looked up first and a person it lacks is skipped.
  events: {
    batchSize: 50,
    // Brevo takes ten requests a second, and each event is two.
    lanes: 1,
    skip: (e) => (e.email ? undefined : "no email to find the person in Brevo by"),
    map: (e) => ({
      event_name: slug(e.name, 255),
      identifiers: { email_id: e.email },
      event_date: e.at,
      event_properties: Object.fromEntries(
        Object.entries(e.properties).map(([k, v]) => [k.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 255), v]),
      ),
    }),
    send: (payloads, s, ctx) =>
      oneByOne(payloads, ctx, async (p) => {
        const init = (method: string, json?: unknown) => ({
          method,
          headers: { "api-key": s.apiKey, accept: "application/json", "content-type": "application/json" },
          ...(json !== undefined && { body: JSON.stringify(json) }),
          ...(ctx.signal && { signal: ctx.signal }),
        });
        const found = await ctx.fetch(
          `${API}/contacts/${encodeURIComponent(p.identifiers.email_id)}?identifierType=email_id`,
          init("GET"),
        );
        if (found.status === 404) return { ok: true, skipped: "not a Brevo contact" };
        if (!found.ok) return resultFromResponse(found, ctx.now);
        return ctx.fetch(`${API}/events`, init("POST", p));
      }),
  },
  async erase(people, s, ctx) {
    const list = [
      ...new Set(people.filter((p) => p.type === "email" && p.value).map((p) => p.value.trim().toLowerCase())),
    ];
    for (const email of list)
      await call(
        `/contacts/${encodeURIComponent(email)}?identifierType=email_id`,
        { method: "DELETE" },
        s,
        ctx.fetch,
        true,
      );
    return { status: "confirmed", message: list.length ? "deleted from Brevo" : "no email to delete by" };
  },
});
