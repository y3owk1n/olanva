import { z } from "zod";
import { commerce, contact } from "@olanva/spec/standard";
import { resultFromResponse, type DestinationModule, type Result, type RoutedEvent } from "./destination.js";
import type { Manifest } from "./manifest.js";
import type { Hashed } from "./pii.js";

// D40: a tool described in a file, with no code. It says where the tool takes events, how to sign
// in and what each field holds, and Olanva does the rest. As nothing of it runs, it can only send
// what it names to the host it names. Safe in a browser, as the console builds one.

// What a field can hold, in a marketer's words. sample is what a preview shows.
export const VALUES = [
  { id: "event.name", label: "What happened", group: "The event", sample: "Order Completed" },
  { id: "event.id", label: "Event id", group: "The event", sample: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d" },
  { id: "event.time", label: "When", group: "The event", sample: "2026-12-22T10:00:00.000Z" },
  { id: "event.seconds", label: "When, in seconds since 1970", group: "The event", sample: 1797933600 },
  { id: "person.email", label: "Email", group: "The person", sample: "ana@example.com" },
  {
    id: "person.emailHashed",
    label: "Email, hashed",
    group: "The person",
    sample: "ea5db1a1c5b9e0a0c1a6a2f2f5d7c0b1…",
  },
  { id: "person.phone", label: "Phone", group: "The person", sample: "+60123456789" },
  { id: "person.phoneHashed", label: "Phone, hashed", group: "The person", sample: "5c0f8c1b1f0e7d4a9b2c3d4e5f60718…" },
  { id: "person.firstName", label: "First name", group: "The person", sample: "Ana" },
  { id: "person.lastName", label: "Last name", group: "The person", sample: "Silva" },
  { id: "person.id", label: "Account id", group: "The person", sample: "cus_1042" },
  { id: "order.id", label: "Order number", group: "The order", sample: "SO-1042" },
  { id: "order.value", label: "Amount", group: "The order", sample: 64 },
  { id: "order.currency", label: "Currency", group: "The order", sample: "USD" },
  {
    id: "order.products",
    label: "Products",
    group: "The order",
    sample: [{ id: "monstera", name: "Monstera", price: 32, quantity: 2 }],
  },
  { id: "page.url", label: "Page address", group: "The visit", sample: "https://shop.example/thanks" },
  { id: "campaign.source", label: "Campaign source", group: "The visit", sample: "newsletter" },
  { id: "campaign.medium", label: "Campaign medium", group: "The visit", sample: "email" },
  { id: "campaign.name", label: "Campaign name", group: "The visit", sample: "spring-sale" },
] as const;
export type ValueId = (typeof VALUES)[number]["id"];

const KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;
// Read in one pass, as a file can come from anyone. The spaces are trimmed after.
const HOLE = /\{\{([^{}]*)\}\}/g;
const holes = (s: string) => [...s.matchAll(HOLE)].map((m) => m[1]!.trim());
const HASHED: Record<string, { from: string; kind: Hashed["kind"] }> = {
  "person.emailHashed": { from: "person.email", kind: "email" },
  "person.phoneHashed": { from: "person.phone", kind: "phone" },
};
const known = (h: string) => VALUES.some((v) => v.id === h) || /^(properties|traits)\.[^\s{}]{1,200}$/.test(h);

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
const json: z.ZodType<Json> = z.lazy(() =>
  z.union([
    z.string().max(2000),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(json).max(100),
    z.record(z.string().min(1).max(200), json),
  ]),
);

// Every string in a body, with where it is.
function strings(v: Json, at = ""): [path: string, text: string][] {
  if (typeof v === "string") return [[at, v]];
  if (v === null || typeof v !== "object") return [];
  return Object.entries(v).flatMap(([k, x]) => strings(x as Json, at ? `${at}.${k}` : k));
}

// The host is part of what an admin agrees to, so it is written out. Only its first word can be a
// setting, such as a region, and the rest is shown.
const URL_SHAPE =
  /^https?:\/\/((?:\{\{\s*settings\.[a-zA-Z0-9_]+\s*\}\}\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*)(:\d{2,5})?([/?].*)?$/i;

export const toolFileSchema = z
  .strictObject({
    olanva: z.literal("tool"),
    version: z.string().regex(/^\d+\.\d+\.\d+$/, "a version such as 1.0.0"),
    name: z.string().regex(/^[a-z][a-z0-9-]{1,62}$/, "lowercase letters, digits and -"),
    title: z.string().trim().min(1).max(100),
    // Where its newest version always is (B289).
    updates: z
      .url({ protocol: /^https$/ })
      .max(2000)
      .optional(),
    category: z.enum(["ads", "analytics", "messaging", "other"]).default("other"),
    // What a visitor has to agree to before the tool gets anything about them.
    purposes: z.array(z.string().min(1).max(40)).min(1).max(10).default(["marketing"]),
    settings: z
      .array(
        z.strictObject({
          key: z.string().regex(KEY, "letters, digits and _, starting with a letter"),
          title: z.string().trim().min(1).max(80),
          help: z.string().max(500).optional(),
          secret: z.boolean().default(false),
          optional: z.boolean().default(false),
        }),
      )
      .max(20)
      .default([]),
    request: z.strictObject({
      url: z
        .string()
        .max(2000)
        .regex(URL_SHAPE, "a web address whose host is written out, such as https://api.example.com/events"),
      method: z.enum(["POST", "PUT", "PATCH"]).default("POST"),
      headers: z.record(z.string().regex(/^[A-Za-z0-9-]{1,100}$/, "a header name"), z.string().max(2000)).default({}),
      format: z.enum(["json", "form"]).default("json"),
      body: z.record(z.string().min(1).max(200), json),
    }),
    // The tool's own name for each event it takes. Left out, it takes every one by its own name.
    events: z.record(z.string().min(1).max(200), z.string().min(1).max(200)).optional(),
    // What an event has to have, or it is not sent.
    needs: z.array(z.string()).max(10).default([]),
    guide: z.array(z.string().min(1).max(500)).max(10).default([]),
  })
  .superRefine((f, ctx) => {
    const say = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
    const keys = f.settings.map((s) => s.key);
    if (new Set(keys).size !== keys.length) say(["settings"], "two settings have the same key");
    // An address and headers are the same for every event, and are seen in logs, so they never hold a person.
    const own = (path: string[], text: string) => {
      for (const h of holes(text))
        if (!h.startsWith("settings.") || !keys.includes(h.slice(9))) say(path, `{{${h}}} is not one of its settings`);
    };
    own(["request", "url"], f.request.url);
    for (const [k, v] of Object.entries(f.request.headers)) own(["request", "headers", k], v);
    for (const [at, text] of strings(f.request.body)) {
      for (const h of holes(text)) {
        if (h.startsWith("settings.") ? !keys.includes(h.slice(9)) : !known(h))
          say(["request", "body", ...at.split(".")], `{{${h}}} is not something an event has`);
        else if (HASHED[h] && (holes(text).length > 1 || text.replace(HOLE, "").trim()))
          say(["request", "body", ...at.split(".")], "a hashed value stands alone in its field");
      }
    }
    for (const n of f.needs) if (!known(n) || HASHED[n]) say(["needs"], `${n} is not something an event has`);
    if (f.request.format === "form" && Object.values(f.request.body).some((v) => typeof v === "object" && v !== null))
      say(["request", "body"], "a form has no fields inside fields");
  });
export type ToolFile = z.infer<typeof toolFileSchema>;

// The host it sends to, as shown before it is added.
export function hostOf(url: string): string {
  const host = URL_SHAPE.exec(url)?.[1] ?? "";
  return host.replace(/^\{\{[^{}]*\}\}\./, "*.").toLowerCase();
}
// What says who someone is, so an admin is asked for it (D42).
const PERSONAL =
  /^(person\.(email|phone|firstName|lastName)|(traits|properties)\.(e-?mail|phone|mobile|name|first_?name|last_?name|address|birthday)\b)/i;
export const toolManifest = (f: ToolFile): Manifest => ({
  ...(f.updates && { updates: f.updates }),
  modules: [
    {
      kind: "destination",
      name: f.name,
      title: f.title,
      hosts: [hostOf(f.request.url)],
      purposes: f.purposes,
      ...(strings(f.request.body as Json).some(([, t]) => holes(t).some((h) => PERSONAL.test(h))) && {
        personal: true,
      }),
    },
  ],
});

const at = (v: unknown, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>((x, k) => (x && typeof x === "object" ? (x as Record<string, unknown>)[k] : undefined), v);

// What an event holds under each name a field can ask for.
function valueIn(e: Record<string, any>): (id: string) => unknown {
  const props = (e["properties"] ?? {}) as Record<string, unknown>;
  const c = commerce(props);
  const who = contact(e);
  const ctx = (e["context"] ?? {}) as Record<string, any>;
  const time = Date.parse(String(e["timestamp"] ?? e["receivedAt"] ?? ""));
  const when = Number.isNaN(time) ? Date.now() : time;
  const all: Record<string, unknown> = {
    "event.name": e["event"],
    "event.id": e["messageId"],
    "event.time": new Date(when).toISOString(),
    "event.seconds": Math.floor(when / 1000),
    "person.email": who.email,
    "person.phone": who.phone,
    "person.emailHashed": who.email,
    "person.phoneHashed": who.phone,
    "person.firstName": who.firstName,
    "person.lastName": who.lastName,
    "person.id": e["userId"],
    "order.id": c.orderId,
    "order.value": c.value,
    "order.currency": c.currency,
    "order.products": c.products.length ? c.products : undefined,
    "page.url": props["url"] ?? ctx["page"]?.["url"],
    "campaign.source": ctx["campaign"]?.["source"],
    "campaign.medium": ctx["campaign"]?.["medium"],
    "campaign.name": ctx["campaign"]?.["name"],
  };
  return (id) => {
    const v = id.startsWith("properties.")
      ? at(props, id.slice(11))
      : id.startsWith("traits.")
        ? (at(e["traits"], id.slice(7)) ?? at(ctx["traits"], id.slice(7)))
        : all[id];
    return v === null || v === "" ? undefined : v;
  };
}

// A body with its holes filled. A field is left out when anything it names is missing.
export function fill(v: Json, value: (id: string) => unknown): unknown {
  if (typeof v === "string") {
    const names = holes(v);
    if (!names.length) return v;
    // A hole alone keeps its kind, so an amount stays a number.
    if (names.length === 1 && v.trim().replace(HOLE, "") === "") return value(names[0]!);
    const found = names.map(value);
    if (found.some((x) => x === undefined)) return undefined;
    let i = 0;
    return v.replace(HOLE, () => {
      const x = found[i++];
      return typeof x === "object" ? JSON.stringify(x) : String(x);
    });
  }
  if (Array.isArray(v)) return v.map((x) => fill(x, value)).filter((x) => x !== undefined);
  if (v === null || typeof v !== "object") return v;
  const out = Object.entries(v).flatMap(([k, x]) => {
    const f = fill(x, value);
    return f === undefined ? [] : [[k, f] as const];
  });
  // A group whose every field is missing says nothing.
  return out.length || !Object.keys(v).length ? Object.fromEntries(out) : undefined;
}
// What the console shows while one is made.
export const sampleBody = (body: Json, settings: (key: string) => string): unknown =>
  fill(body, (id) =>
    id.startsWith("settings.")
      ? settings(id.slice(9))
      : (VALUES.find((v) => v.id === id)?.sample ?? `your ${id.split(".").at(-1)}`),
  );

type Settings = Record<string, string | undefined>;
const SETTING = /^settings\./;
const words = (id: string) => VALUES.find((v) => v.id === id)?.label.toLowerCase() ?? id.split(".").at(-1)!;

// The file as the same kind of module every other tool is.
export function toolModule(f: ToolFile): DestinationModule<Settings> {
  const text = strings(f.request.body);
  const used = new Set(text.flatMap(([, t]) => holes(t)));
  const ids = (["email", "phone"] as const).filter(
    (k) => used.has(`person.${k}`) || used.has(`person.${k}Hashed`) || f.needs.includes(`person.${k}`),
  );
  const hashed = text.flatMap(([path, t]) =>
    holes(t).flatMap((h) => (HASHED[h] ? [{ path, kind: HASHED[h].kind }] : [])),
  );
  const named = f.events && new Map(Object.entries(f.events));
  // A destination's rule may give it the tool's own name already.
  const nameOf = (event: string): string | undefined =>
    named ? (named.get(event) ?? [...named.values()].find((as) => as === event)) : event;
  const host = hostOf(f.request.url);
  return {
    name: f.name,
    title: f.title,
    category: f.category,
    settings: z.object(
      Object.fromEntries(
        f.settings.map((s) => {
          const one = z.string().trim().min(1).max(4000);
          return [
            s.key,
            (s.optional ? one.optional() : one).meta({ title: s.title, ...(s.help && { description: s.help }) }),
          ];
        }),
      ),
    ) as unknown as z.ZodType<Settings>,
    secrets: f.settings.filter((s) => s.secret).map((s) => s.key),
    purposes: f.purposes,
    defaultPath: "server",
    guide: f.guide,
    testMode: "marked",
    maxEventAgeMs: 7 * 86_400_000,
    ...(named && { names: [...new Set(named.values())] }),
    // An event that says too little borrows the person's own email or phone, as for a messaging tool (D29).
    ...(ids.length && { match: { clickIds: [], cookies: [], profile: { ids } } }),
    ...(hashed.length && { hashed }),
    skip(e) {
      if (e.type !== "track" || nameOf(String(e.event)) === undefined) return undefined;
      const value = valueIn(e as Record<string, any>);
      const missing = f.needs.filter((n) => value(n) === undefined);
      return missing.length ? `it has no ${missing.map(words).join(" or ")}, which ${f.title} needs` : undefined;
    },
    map(e: RoutedEvent, s) {
      const event = e.type === "track" ? nameOf(String(e.event)) : undefined;
      if (event === undefined) return null;
      const value = valueIn({ ...e, event });
      return fill(f.request.body, (id) => (SETTING.test(id) ? s[id.slice(9)] : value(id))) ?? {};
    },
    validate: () => [],
    errors: [
      {
        match: /^HTTP 40[13]$|unauthori[sz]ed|forbidden/i,
        fix: `${f.title} refused the key. Check it and connect again.`,
      },
      { match: /^HTTP 404$/, fix: "Nothing answers at this address. Check the tool's file." },
      { match: /^could not reach /, fix: `${host} did not answer. Olanva tries again.` },
    ],
    server: {
      batchSize: 50,
      // One event a request, ten at a time.
      async send(payloads, s, ctx) {
        const put = (text: string, safe: (v: string) => string) =>
          text.replace(HOLE, (_, h: string) => safe(s[h.trim().slice(9)] ?? ""));
        const [, origin = "", rest = ""] = /^(https?:\/\/[^/?]*)(.*)$/i.exec(f.request.url)!;
        let bad: string | undefined;
        const url =
          put(origin, (v) => {
            // A first word of a host and no more, or a setting could send events elsewhere.
            if (!/^[a-z0-9-]{1,63}$/i.test(v)) bad = v;
            return v;
          }) + put(rest, encodeURIComponent);
        if (bad !== undefined)
          return payloads.map(() => ({
            ok: false,
            retryable: false,
            error: { message: `${bad || "An empty setting"} can't be part of the address ${host}` },
          }));
        const headers = Object.fromEntries(
          Object.entries(f.request.headers).flatMap(([k, v]) =>
            holes(v).some((h) => !s[h.slice(9)]) ? [] : [[k, put(v, (x) => x)]],
          ),
        );
        const one = async (p: unknown): Promise<Result> => {
          const form = f.request.format === "form";
          try {
            const res = await ctx.fetch(url, {
              method: f.request.method,
              headers: {
                ...headers,
                "content-type": form ? "application/x-www-form-urlencoded" : "application/json",
                ...(ctx.test && { "x-olanva-test": "true" }),
              },
              body: form
                ? new URLSearchParams(Object.entries(p as object).map(([k, v]) => [k, String(v)])).toString()
                : JSON.stringify(p),
              // Followed, an answer could send the event to a host nobody agreed to.
              redirect: "manual",
              ...(ctx.signal ? { signal: ctx.signal } : {}),
            });
            return await resultFromResponse(res, ctx.now);
          } catch (err) {
            return { ok: false, retryable: true, error: { message: `could not reach ${host}: ${String(err)}` } };
          }
        };
        const out: Result[] = [];
        let next = 0;
        const lane = async () => {
          for (let i = next++; i < payloads.length; i = next++) out[i] = await one(payloads[i]);
        };
        await Promise.all(Array.from({ length: Math.min(10, payloads.length) }, lane));
        return out;
      },
    },
  };
}
