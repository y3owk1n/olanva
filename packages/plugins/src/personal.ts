import type { DestinationModule, ErasedId, RoutedEvent } from "@olanva/plugin-kit";

// D42: what a tool gets when it may not see personal details. Its ids stay, as a tool needs one to
// tell people apart, and so do the click ids that say which ad they came from.

// These say who someone is, whatever comes before them, as in customer_phone.
const ALWAYS = new Set([
  "email",
  "emails",
  "mail",
  "phone",
  "phones",
  "mobile",
  "cellphone",
  "telephone",
  "tel",
  "whatsapp",
  "firstname",
  "lastname",
  "fname",
  "lname",
  "surname",
  "fullname",
  "middlename",
  "zip",
  "zipcode",
  "postcode",
  "postalcode",
  "street",
  "birthday",
  "birthdate",
  "dob",
  "ip",
  "ipaddress",
  "ssn",
  "passport",
]);
// Still the same thing with one of these after it, as in phone_number. email_campaign isn't.
const STILL = new Set(["address", "number", "no", "raw", "value", "text", "hash", "hashed", "sha256", "md5"]);
// A name or an address is a person's after one of these. It may be a product's or a page's.
const WHOSE = new Set([
  "first",
  "last",
  "full",
  "middle",
  "given",
  "family",
  "nick",
  "display",
  "legal",
  "customer",
  "client",
  "user",
  "buyer",
  "contact",
  "person",
  "member",
  "guest",
  "patient",
  "student",
  "recipient",
  "shopper",
  "lead",
  "billing",
  "shipping",
  "delivery",
  "home",
  "mailing",
  "street",
  "postal",
  "ip",
]);
const THEIRS = new Set(["name", "names", "address", "addresses", "line"]);
const PART = new Set(["first", "last", "middle", "given", "family", "nickname"]);
// What is right under one of these is about a person.
const UNDER = new Set([
  "traits",
  "customer",
  "client",
  "user",
  "buyer",
  "contact",
  "person",
  "member",
  "guest",
  "patient",
  "student",
  "recipient",
  "shopper",
  "lead",
  "billing",
  "shipping",
  "address",
]);
const JOINED = new RegExp(
  `^(${[...WHOSE].join("|")})(${[...ALWAYS, "phonenumber", "mobilenumber", "emailaddress", "name", "address"].join("|")})$`,
);

// address1 and address_1 are address.
const wordsOf = (k: string) =>
  k
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((w) => (w === "sha256" || w === "md5" ? w : w.replace(/\d+$/, "")))
    .filter(Boolean);

function personal(key: string, person: boolean): boolean {
  if (key.length > 200) return false;
  const w = wordsOf(key);
  const last = w.at(-1);
  if (!last) return false;
  const joined = w.join("");
  if (
    ALWAYS.has(last) ||
    ALWAYS.has(joined) ||
    JOINED.test(joined) ||
    /^(phonenumber|mobilenumber|emailaddress|.*(dateofbirth|zipcode|postcode|postalcode))$/.test(joined)
  )
    return true;
  if (STILL.has(last) && w.slice(0, -1).some((x) => ALWAYS.has(x))) return true;
  if (THEIRS.has(last)) return w.length === 1 ? person : w.slice(0, -1).some((x) => WHOSE.has(x));
  return person && w.length === 1 && PART.has(last);
}
// A name told in parts, such as { first, last }.
const inParts = (v: unknown) => !!v && typeof v === "object" && Object.keys(v).some((k) => PART.has(k.toLowerCase()));

// Each run of characters that an email could be in, looked at once, however long the text.
const RUN = /[^\s"'<>?&=:/,;()[\]{}|\\]+/g;
// logo@2x.png is a picture.
const FILE = /\.(png|jpe?g|gif|webp|avif|svg|ico|css|js|mjs|json|mp4|webm|pdf|woff2?)$/i;
function isEmail(whole: string): boolean {
  const run = whole.replace(/[.!*']+$/, "");
  const at = run.search(/@|%(25)*40/);
  const dot = run.lastIndexOf(".");
  return at > 0 && dot > at + 1 && dot < run.length - 2 && !FILE.test(run);
}
const PHONE = /^\+\d[\d\s().-]{6,20}$/;
function clean(text: string): string {
  let t = text;
  if (t.includes("="))
    t = t.replace(/([?&;]|^)([A-Za-z0-9_.%[\]-]{1,60})=([^&#;\s]*)/g, (whole, before: string, key: string) =>
      personal(key, false) ? `${before}${key}=` : whole,
    );
  if (/@|%(25)*40/.test(t)) t = t.replace(RUN, (run) => (isEmail(run) ? "" : run));
  return PHONE.test(t.trim()) ? "" : t;
}

function strip(v: unknown, person: boolean): unknown {
  if (typeof v === "string") return clean(v);
  if (Array.isArray(v)) return v.map((x) => strip(x, person));
  if (!v || typeof v !== "object" || v instanceof Date) return v;
  return Object.fromEntries(
    Object.entries(v)
      // Whether they have one, or opted in, isn't the thing itself.
      .filter(
        ([k, x]) => typeof x === "boolean" || (!personal(k, person) && !(wordsOf(k).at(-1) === "name" && inParts(x))),
      )
      .map(([k, x]) => [k, strip(x, UNDER.has(wordsOf(k).at(-1) ?? ""))]),
  );
}

export function withoutPersonal(event: RoutedEvent): RoutedEvent {
  // What tells one event from another stays as it is.
  const { context, messageId, ...rest } = event;
  const ctx = (context ?? {}) as Record<string, unknown>;
  const ids = Array.isArray(ctx["externalIds"])
    ? ctx["externalIds"].filter(
        (x: { type?: string; id?: unknown } | null) => x && !personalId(String(x.type), String(x.id)),
      )
    : undefined;
  const out = strip(
    { ...rest, ...(context !== undefined && { context: { ...ctx, ...(ids && { externalIds: ids }) } }) },
    false,
  ) as RoutedEvent;
  out.messageId = messageId;
  // An id that was only an email or a phone says nothing now.
  for (const k of ["userId", "anonymousId"]) if (out[k] === "") delete out[k];
  return out;
}
const personalId = (type: string, id: string) => type === "email" || type === "phone" || clean(id) !== id;

// The module with personal details kept from it.
export function unseeing(m: DestinationModule<any>): DestinationModule<any> {
  const no = () =>
    Promise.reject(
      new Error(
        `${m.title} isn't allowed to see personal details, so it can't take audiences. An admin can allow it under Tools`,
      ),
    );
  return {
    ...m,
    sees: withoutPersonal,
    map: (e, s) => m.map(withoutPersonal(e), s),
    ...(m.filter && { filter: (e, s) => m.filter!(withoutPersonal(e), s) }),
    ...(m.skip && { skip: (e, s) => m.skip!(withoutPersonal(e), s) }),
    ...(m.erase && {
      erase: (ids: ErasedId[], s, ctx) =>
        m.erase!(
          ids.filter((i) => !personalId(i.type, i.value)),
          s,
          ctx,
        ),
    }),
    ...(m.audience && {
      audience: {
        ...m.audience,
        ...(m.audience.create && { create: no }),
        ...(m.audience.add && { add: no }),
        ...(m.audience.remove && { remove: no }),
        ...(m.audience.replace && { replace: no }),
      },
    }),
  };
}
