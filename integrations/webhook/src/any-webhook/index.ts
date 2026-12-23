import { createHash } from "node:crypto";
import { z } from "zod";
import { at, defineSource, eventSetting, text, type SourceEvent } from "@olanva/plugin-kit";

// Any app or automation that can post to an address: Zapier, Make, n8n, a checkout, a form (B378). Its address is
// too long to guess, so nothing has to be signed, and who it was and how much are found by what the fields are called.
const field = (title: string) =>
  z.string().trim().max(200).optional().meta({
    title,
    description: "Only when it isn't found by itself. Its place in what is sent, such as customer.email.",
  });
const settings = z.object({
  event: eventSetting("Lead Created"),
  cents: z.boolean().default(false).meta({ title: "Amounts are in cents, such as 2599 for 25.99" }),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^([A-Z]{3})?$/, "three letters, such as USD")
    .optional()
    .meta({ title: "Currency", description: "For amounts that come without one, such as USD." }),
  when: z
    .string()
    .trim()
    .max(300)
    .regex(/^([^=]+=.+)?$/, "a field and its value, such as event=order.success")
    .optional()
    .meta({
      title: "Only when",
      description:
        "For an app that sends other things here too. A field and its value, such as event=order.success. What doesn't fit is left out.",
    }),
  id: field("Order or record number"),
  email: field("Email"),
  phone: field("Phone"),
  amount: field("Amount"),
});

type Found = { path: string; key: string; value: string };
const ZERO = new Set("BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF UGX VND VUV XAF XOF XPF".split(" "));
const CLICKS = [
  "gclid",
  "gbraid",
  "wbraid",
  "fbclid",
  "ttclid",
  "msclkid",
  "li_fat_id",
  "ScCid",
  "epik",
  "oppref",
  "rdt_cid",
];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Whose address it may be and isn't the buyer's.
const OTHERS = /merchant|seller|vendor|affiliate|sender|support|owner|admin|organi[sz]er|from|reply/i;
const flat = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");

function read(body: string, type: string | undefined): Record<string, unknown> | undefined {
  if (/form-urlencoded/i.test(type ?? "")) {
    const out: Record<string, unknown> = {};
    // customer[email] is customer.email.
    for (const [k, v] of new URLSearchParams(body)) {
      const keys = k.replace(/\]/g, "").split("[").filter(Boolean);
      if (!keys.length || keys.some((x) => x === "__proto__" || x === "constructor" || x === "prototype")) continue;
      let node = out;
      for (const key of keys.slice(0, -1))
        node = (node[key] = typeof node[key] === "object" && node[key] ? node[key] : {}) as Record<string, unknown>;
      node[keys.at(-1)!] = v;
    }
    return out;
  }
  try {
    const v = JSON.parse(body) as unknown;
    // Some send a list of one.
    const one = Array.isArray(v) ? v[0] : v;
    return one && typeof one === "object" ? (one as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function fieldsOf(node: unknown, path = "", out: Found[] = [], depth = 0): Found[] {
  if (out.length >= 500 || depth > 8 || node === null || typeof node !== "object") return out;
  for (const [k, v] of Object.entries(node)) {
    const here = path ? `${path}.${k}` : k;
    if (typeof v === "string" || typeof v === "number") out.push({ path: here, key: k, value: String(v).trim() });
    else fieldsOf(v, here, out, depth + 1);
  }
  return out;
}

export const anyWebhook = defineSource({
  name: "any-webhook",
  title: "Any webhook",
  kind: "webhook",
  about: "Takes what Zapier, Make, a checkout or a form sends, and finds who it was and how much",
  settings,
  secrets: [],
  guide: [
    "Connect here first. The next page shows an address of your own. Anyone who has it can add events, so share it with that app only.",
    "Paste it where the app asks for a webhook, or in a webhook step of Zapier, Make or n8n.",
    "Send a test, then look under Events. The email, phone, name, amount, currency, order number, campaign and ad click are found by themselves. Nothing else is kept.",
  ],
  verify: () => undefined,
  hook(h, s) {
    const body = read(h.body, h.header("content-type"));
    if (!body) return { rejected: "the body is neither JSON nor a form" };
    if (s.when) {
      const i = s.when.indexOf("=");
      if (text(at(body, s.when.slice(0, i).trim())) !== s.when.slice(i + 1).trim())
        return { ignored: "not what this source is for" };
    }
    // The ones nearest the top first, as an order's own id is above its customer's.
    const depth = (f: Found) => f.path.split(".").length;
    const fields = fieldsOf(body).sort((a, b) => depth(a) - depth(b));
    const by = (names: string[], ok: (f: Found) => boolean = () => true) => {
      for (const n of names) {
        const hit = fields.find((f) => flat(f.key) === n && f.value && ok(f));
        if (hit) return hit.value;
      }
      return undefined;
    };
    const told = (path: string | undefined) => (path ? text(at(body, path)) : undefined);
    const email =
      told(s.email) ??
      fields.find((f) => /e-?mail/i.test(f.path) && !OTHERS.test(f.path) && EMAIL.test(f.value))?.value ??
      fields.find((f) => !OTHERS.test(f.path) && EMAIL.test(f.value))?.value;
    const phone =
      told(s.phone) ??
      fields.find(
        (f) =>
          /phone|mobile|whatsapp|^tel$/i.test(f.key) && !OTHERS.test(f.path) && /^[+\d][\d\s().-]{5,24}$/.test(f.value),
      )?.value;
    const whole = by(
      ["fullname", "customername", "buyername", "contactname", "name"],
      (f) => !/product|item|form|campaign|event|plan/i.test(f.path),
    );
    const [first, ...rest] = (whole ?? "").split(" ");
    const traits = Object.fromEntries(
      Object.entries({
        email,
        phone,
        firstName: by(["firstname", "customerfirstname", "fname"]) ?? first,
        lastName: by(["lastname", "customerlastname", "lname", "surname"]) ?? rest.join(" "),
      }).filter(([, v]) => v),
    );
    const visitor = by(["olanvaid", "olanvavisitor"]);
    if (!email && !phone && !visitor)
      return { rejected: "nothing in it says who it was: no email, phone or visitor id" };

    const number = (v: string | undefined) => {
      const n =
        v === undefined
          ? Number.NaN
          : Number(
              v
                .replace(/[^\d.,-]/g, "")
                .replace(/,(?=\d{3}\b)/g, "")
                .replace(",", "."),
            );
      return Number.isFinite(n) && v !== "" ? n : undefined;
    };
    const isMoney = (f: Found) => number(f.value) !== undefined && !/item|product|line/i.test(f.path);
    const raw = number(
      told(s.amount) ??
        by(
          [
            "ordertotal",
            "grandtotal",
            "totalamount",
            "amounttotal",
            "amountpaid",
            "paidamount",
            "totalprice",
            "total",
            "amount",
            "revenue",
            "value",
            "price",
          ],
          isMoney,
        ),
    );
    const currency =
      by(["currency", "currencycode", "ordercurrency"], (f) => /^[a-z]{3}$/i.test(f.value))?.toUpperCase() ??
      (s.currency || undefined);
    const amount = raw === undefined ? undefined : s.cents && !ZERO.has(currency ?? "") ? raw / 100 : raw;
    const id =
      told(s.id) ??
      by([
        "orderid",
        "ordernumber",
        "transactionid",
        "paymentid",
        "invoiceid",
        "chargeid",
        "submissionid",
        "responseid",
        "leadid",
        "eventid",
        "reference",
        "uuid",
        "id",
      ]);

    const link = fields
      .map((f) => f.value)
      .find((v) => /^https?:\/\/\S+[?&](utm_source|gclid|fbclid|ttclid|msclkid)=/.test(v));
    const query = link && URL.canParse(link) ? new URL(link).searchParams : new URLSearchParams();
    const utm = (k: string) => by([`utm${k}`]) ?? query.get(`utm_${k}`) ?? undefined;
    const campaign = Object.fromEntries(
      Object.entries({
        source: utm("source"),
        medium: utm("medium"),
        name: utm("campaign"),
        term: utm("term"),
        content: utm("content"),
      }).filter(([, v]) => v),
    );
    const clicks = Object.fromEntries(
      CLICKS.flatMap((k) => {
        const v = by([flat(k)]) ?? query.get(k);
        return v ? [[k, v]] : [];
      }),
    );
    const now = Date.now();
    const came = Object.keys(campaign).length > 0 || Object.keys(clicks).length > 0;
    const event: SourceEvent = {
      type: "track",
      event: s.event,
      // The same body again is the same thing, for an app that numbers nothing.
      dedupKey: id ?? createHash("sha256").update(h.raw).digest("hex").slice(0, 32),
      ...(visitor && { anonymousId: visitor }),
      properties: {
        ...(id && amount !== undefined && { order_id: id }),
        ...(amount !== undefined && { value: amount, ...(currency && { currency }) }),
        ...(by(["formname", "formtitle"]) && { form: by(["formname", "formtitle"]) }),
      },
      context: {
        traits,
        ...(Object.keys(campaign).length && { campaign }),
        ...(link && { page: { url: link } }),
        ...(Object.keys(clicks).length && {
          clickIds: clicks,
          clickSeen: Object.fromEntries(Object.keys(clicks).map((k) => [k, now])),
        }),
        ...(came && !visitor && { arrived: true }),
      },
    };
    return { events: [event] };
  },
});
