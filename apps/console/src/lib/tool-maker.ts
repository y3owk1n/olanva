import type { ToolFile, ValueId } from "@olanva/plugin-kit/tool-file";

// B285: what the page that makes a tool file asks for, and the file it stands for.
export type Holds =
  | { kind: "value"; value: ValueId }
  | { kind: "detail"; name: string }
  | { kind: "text"; text: string };
export type FieldRow = { name: string; holds: Holds; must: boolean };
export type Draft = {
  title: string;
  category: ToolFile["category"];
  url: string;
  method: ToolFile["request"]["method"];
  format: ToolFile["request"]["format"];
  // prefix: a word some tools want before the key, such as Bearer.
  key: { how: "none" | "bearer" | "header"; header: string; prefix: string };
  // Sent as they are with every event, such as a version.
  headers: Record<string, string>;
  fields: FieldRow[];
  // Null takes every tracked event by its own name.
  events: { event: string; as: string }[] | null;
  consent: string;
};
export const BLANK: Draft = {
  title: "",
  category: "messaging",
  url: "",
  method: "POST",
  format: "json",
  key: { how: "bearer", header: "X-Api-Key", prefix: "" },
  headers: {},
  fields: [
    { name: "event", holds: { kind: "value", value: "event.name" }, must: false },
    { name: "email", holds: { kind: "value", value: "person.email" }, must: true },
  ],
  events: null,
  consent: "marketing",
};

const NO_KEY: Draft["key"] = { how: "none", header: "X-Api-Key", prefix: "" };

export const nameOf = (title: string) =>
  title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "")
    .slice(0, 60);

const textOf = (h: Holds) =>
  h.kind === "value" ? `{{${h.value}}}` : h.kind === "detail" ? `{{properties.${h.name}}}` : h.text;

// A name with dots is a field inside a field, such as customer.email.
function nest(rows: FieldRow[]): ToolFile["request"]["body"] {
  const out: Record<string, any> = {};
  for (const r of rows) {
    const keys = r.name.trim().split(".").filter(Boolean);
    if (!keys.length) continue;
    let node = out;
    for (const k of keys.slice(0, -1))
      node = node[k] !== null && typeof node[k] === "object" ? node[k] : (node[k] = {});
    node[keys.at(-1)!] = textOf(r.holds);
  }
  return out;
}

export function toFile(d: Draft, version = "1.0.0"): unknown {
  const keyed = d.key.how !== "none";
  // What must be there, by its plain value, as a hashed email is missing when the email is.
  const needs = d.fields.flatMap((f) =>
    !f.must || f.holds.kind === "text"
      ? []
      : [f.holds.kind === "detail" ? `properties.${f.holds.name}` : f.holds.value.replace(/Hashed$/, "")],
  );
  return {
    olanva: "tool",
    version,
    name: nameOf(d.title),
    title: d.title.trim(),
    category: d.category,
    purposes: [d.consent],
    settings: keyed
      ? [
          {
            key: "key",
            title: "Key",
            help: `In ${d.title.trim()}, usually under Settings, then API.`,
            secret: true,
            optional: false,
          },
        ]
      : [],
    request: {
      url: d.url.trim(),
      method: d.method,
      headers: {
        ...d.headers,
        ...(d.key.how === "bearer"
          ? { Authorization: "Bearer {{settings.key}}" }
          : d.key.how === "header"
            ? { [d.key.header.trim()]: `${d.key.prefix}{{settings.key}}` }
            : {}),
      },
      format: d.format,
      body: nest(d.fields),
    },
    ...(d.events && { events: Object.fromEntries(d.events.map((e) => [e.event, e.as.trim() || e.event])) }),
    needs: [...new Set(needs)],
    guide: [],
  };
}

const flat = (v: unknown, at = ""): [string, unknown][] =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? Object.entries(v).flatMap(([k, x]) => flat(x, at ? `${at}.${k}` : k))
    : [[at, v]];

// A file as the page can show it, or null for one written by hand with more in it.
export function fromFile(f: ToolFile): Draft | null {
  const secret = f.settings[0];
  if (
    f.settings.length > 1 ||
    (secret && (secret.key !== "key" || !secret.secret)) ||
    f.purposes.length > 1 ||
    f.guide.length
  )
    return null;
  const entry = Object.entries(f.request.headers).find(([, v]) => v.includes("{{settings.key}}"));
  const rows = flat(f.request.body);
  if (rows.some(([, v]) => typeof v !== "string")) return null;
  const d: Draft = {
    title: f.title,
    category: f.category,
    url: f.request.url,
    method: f.request.method,
    format: f.request.format,
    key: !entry
      ? NO_KEY
      : entry[0] === "Authorization" && entry[1] === "Bearer {{settings.key}}"
        ? { ...NO_KEY, how: "bearer" }
        : { how: "header", header: entry[0], prefix: entry[1].replace(/\{\{settings\.key\}\}$/, "") },
    headers: Object.fromEntries(Object.entries(f.request.headers).filter(([k]) => k !== entry?.[0])),
    fields: rows.map(([name, v]) => {
      const one = /^\{\{([^{}]+)\}\}$/.exec(String(v))?.[1];
      const holds: Holds = !one
        ? { kind: "text", text: String(v) }
        : one.startsWith("properties.")
          ? { kind: "detail", name: one.slice(11) }
          : { kind: "value", value: one as ValueId };
      return { name, holds, must: !!one && f.needs.includes(one.replace(/Hashed$/, "")) };
    }),
    events: f.events ? Object.entries(f.events).map(([event, as]) => ({ event, as })) : null,
    consent: f.purposes[0]!,
  };
  // Shown only when nothing in it would be lost.
  const same = (x: unknown): string =>
    JSON.stringify(x, (_, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
        : v,
    );
  const strip = (x: any) => ({
    ...x,
    settings: x.settings.map(({ help: _, title: __, ...s }: any) => s),
    needs: [...x.needs].sort(),
  });
  return same(strip(toFile(d, f.version))) === same(strip(f)) ? d : null;
}

// What a field of that name most likely holds, read from the example's own value too.
function guess(name: string, sample: unknown): Holds {
  const last = name
    .split(".")
    .at(-1)!
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  const parent = name.toLowerCase();
  const v = (value: ValueId): Holds => ({ kind: "value", value });
  const hashed = typeof sample === "string" && /^[0-9a-f]{64}$/i.test(sample);
  if (/^(email|mail|emailaddress|em)$/.test(last) || last.endsWith("email"))
    return v(hashed ? "person.emailHashed" : "person.email");
  if (/(phone|phonenumber|mobile|msisdn|tel|ph)$/.test(last)) return v(hashed ? "person.phoneHashed" : "person.phone");
  if (/^(firstname|fname|givenname)$/.test(last)) return v("person.firstName");
  if (/^(lastname|lname|surname|familyname)$/.test(last)) return v("person.lastName");
  if (
    /^(userid|customerid|externalid|memberid|contactid)$/.test(last) ||
    (last === "id" && /(user|customer|member|contact|person)/.test(parent))
  )
    return v("person.id");
  if (
    /^(orderid|ordernumber|transactionid|reference|ref)$/.test(last) ||
    (last === "id" && /order|transaction/.test(parent))
  )
    return v("order.id");
  if (/^(amount|value|total|price|revenue|ordertotal|points)$/.test(last)) return v("order.value");
  if (/currency/.test(last)) return v("order.currency");
  if (/^(products|items|lineitems|contents)$/.test(last)) return v("order.products");
  // Some wrap everything in an object that only says what it is.
  if (last === "type" && /^(event|events|profile|contact|user|object|track)$/i.test(String(sample)))
    return { kind: "text", text: String(sample) };
  if (
    /^(event|eventname|action|activity|type|eventtype|metric|trigger)$/.test(last) ||
    (last === "name" && /event|metric/.test(parent))
  )
    return v("event.name");
  if (/^(eventid|messageid|idempotencykey|uniqueid|uuid|id)$/.test(last)) return v("event.id");
  if (/(time|date|timestamp|at|occurredat|createdat)$/.test(last) && last !== "format")
    return v(typeof sample === "number" ? "event.seconds" : "event.time");
  if (/^(url|pageurl|link|page)$/.test(last)) return v("page.url");
  if (/^(source|utmsource)$/.test(last)) return v("campaign.source");
  if (/^(medium|utmmedium)$/.test(last)) return v("campaign.medium");
  if (/^(campaign|campaignname|utmcampaign)$/.test(last)) return v("campaign.name");
  return {
    kind: "text",
    text:
      sample === null || sample === undefined
        ? ""
        : typeof sample === "object"
          ? JSON.stringify(sample)
          : String(sample),
  };
}

// A command's words as a shell splits them, quotes and line endings and all.
function shell(text: string): string[] {
  const out: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = undefined;
      else if (c === "\\" && quote === '"' && /["\\$`]/.test(text[i + 1] ?? "")) word += text[++i]!;
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      word ??= "";
    } else if (c === "\\") {
      const next = text[++i];
      // A backslash at the end of a line only carries the command on.
      if (next === "\r") i++;
      else if (next !== "\n" && next !== undefined) word = (word ?? "") + next;
    } else if (/\s/.test(c)) {
      if (word !== undefined) out.push(word);
      word = undefined;
    } else word = (word ?? "") + c;
  }
  if (word !== undefined) out.push(word);
  return out;
}

// The example a tool's own docs give, as curl, read into the page. A key in it is never kept.
export function fromExample(text: string): Partial<Draft> | null {
  const words = shell(text.trim().replace(/^\$\s*/, ""));
  if (words[0] !== "curl") return null;
  const headers: [string, string][] = [];
  let url: string | undefined;
  let method: string | undefined;
  let data: string | undefined;
  const pairs: string[] = [];
  for (let i = 1; i < words.length; i++) {
    const w = words[i]!;
    const [flag, joined] =
      w.startsWith("--") && w.includes("=")
        ? [w.slice(0, w.indexOf("=")), w.slice(w.indexOf("=") + 1)]
        : [w, undefined];
    const take = () => joined ?? words[++i] ?? "";
    if (flag === "-H" || flag === "--header") {
      const h = take();
      const at = h.indexOf(":");
      if (at > 0) headers.push([h.slice(0, at).trim(), h.slice(at + 1).trim()]);
    } else if (flag === "-X" || flag === "--request") method = take().toUpperCase();
    else if (flag === "--url") url = take();
    else if (/^(-d|--data(-raw|-binary|-ascii|-urlencode)?|--json)$/.test(flag)) {
      const d = take();
      data = data === undefined ? d : `${data}&${d}`;
      pairs.push(d);
    } else if (flag === "-u" || flag === "--user") headers.push(["Authorization", `Basic ${take()}`]);
    else if (w.startsWith("-")) {
      // An option that takes a word of its own, and isn't one of ours.
      if (/^(-o|-A|-e|-b|-c|--output|--user-agent|--max-time|--connect-timeout)$/.test(w)) i++;
    } else url ??= w;
  }
  if (!url) return null;
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  let body: [string, unknown][] = [];
  let format: Draft["format"] = "json";
  if (data !== undefined) {
    try {
      const parsed = JSON.parse(data) as unknown;
      body = flat(Array.isArray(parsed) ? parsed[0] : parsed);
    } catch {
      format = "form";
      body = pairs.flatMap((p) => [...new URLSearchParams(p)]);
    }
  }
  const auth = headers.find(([k]) => k.toLowerCase() === "authorization");
  const named = headers.find(([k]) => /(api|access|auth|secret)[-_]?(key|token)|^(x-)?(token|key)$/i.test(k));
  const rest = headers.filter(
    (h) => h !== auth && h !== named && !/^(content-type|accept|content-length|host|user-agent)$/i.test(h[0]),
  );
  return {
    url,
    ...(method === "PUT" || method === "PATCH" ? { method } : { method: "POST" }),
    format,
    key: auth
      ? /^bearer\b/i.test(auth[1])
        ? { ...NO_KEY, how: "bearer" }
        : { how: "header", header: "Authorization", prefix: /^(\S+\s)\S/.exec(auth[1])?.[1] ?? "" }
      : named
        ? { how: "header", header: named[0], prefix: "" }
        : NO_KEY,
    headers: Object.fromEntries(rest),
    ...(body.length && {
      fields: body.filter(([k]) => k).map(([name, sample]) => ({ name, holds: guess(name, sample), must: false })),
    }),
  };
}
