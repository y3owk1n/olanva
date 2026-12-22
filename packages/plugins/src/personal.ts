import type { DestinationModule, ErasedId, RoutedEvent } from "@olanva/plugin-kit";

// D42: what a tool gets when it may not see personal details. Its ids stay, as a tool needs one to
// tell people apart, and so do the click ids that say which ad they came from.

const PERSON = new Set(["email", "emailaddress", "phone", "phonenumber", "mobile", "name", "firstname", "lastname", "fullname", "middlename", "address", "street", "zip", "zipcode", "postalcode", "postcode", "birthday", "birthdate", "dateofbirth", "dob"]);
// These say who someone is wherever they are. A name or an address may be a product's or a page's.
const ANYWHERE = new Set([...PERSON].filter((k) => k !== "name" && k !== "address"));
const EMAIL = /[^\s"'<>?&=:/,;()]+(?:@|%40)[^\s"'<>?&=:/,;()]+\.[a-z]{2,}/gi;

const plain = (k: string) => k.toLowerCase().replace(/[^a-z]/g, "");

function strip(v: unknown, person: boolean): unknown {
  if (typeof v === "string") return v.replace(EMAIL, "");
  if (Array.isArray(v)) return v.map((x) => strip(x, person));
  if (!v || typeof v !== "object" || v instanceof Date) return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k]) => !(person ? PERSON : ANYWHERE).has(plain(k)))
      .map(([k, x]) => [k, strip(x, person || k === "traits")]),
  );
}

export function withoutPersonal(event: RoutedEvent): RoutedEvent {
  const { context, ...rest } = event;
  const { ip: _, externalIds, ...ctx } = (context ?? {}) as Record<string, unknown>;
  const ids = Array.isArray(externalIds) ? externalIds.filter((x: { type?: string }) => x?.type !== "email" && x?.type !== "phone") : undefined;
  const out = strip({ ...rest, ...(context !== undefined && { context: { ...ctx, ...(ids && { externalIds: ids }) } }) }, false) as RoutedEvent;
  // An id that was only an email says nothing now.
  for (const k of ["userId", "anonymousId"]) if (out[k] === "") delete out[k];
  return out;
}

// The module with personal details kept from it.
export function unseeing(m: DestinationModule<any>): DestinationModule<any> {
  const no = () => Promise.reject(new Error(`${m.title} isn't allowed to see personal details, so it can't take audiences. An admin can allow it under Tools`));
  return {
    ...m,
    map: (e, s) => m.map(withoutPersonal(e), s),
    ...(m.filter && { filter: (e, s) => m.filter!(withoutPersonal(e), s) }),
    ...(m.skip && { skip: (e, s) => m.skip!(withoutPersonal(e), s) }),
    ...(m.erase && { erase: (ids: ErasedId[], s, ctx) => m.erase!(ids.filter((i) => i.type !== "email" && i.type !== "phone"), s, ctx) }),
    ...(m.audience && { audience: { ...m.audience, ...(m.audience.create && { create: no }), ...(m.audience.add && { add: no }), ...(m.audience.replace && { replace: no }) } }),
  };
}
