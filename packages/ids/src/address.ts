// B332: a page's address without who opened it, as a link in an email or a form that answers with one
// can carry an email, a phone or a password. What a report needs of an address stays: the page, the
// campaign and the ad click.
const HIDDEN = "hidden";
// Bounded, so a long address made to be slow isn't. Written plainly or as a link spells it.
const EMAIL =
  /(?:[\w.+-]|%2[BDE]|%5F){1,64}(?:@|%40|%2540)(?:[a-z0-9-]{1,63}\.){1,8}(?!(?:png|jpe?g|gif|svg|webp|avif|css|js)\b)[a-z]{2,24}/gi;
const NAMED =
  /([?&#;](?:[\w.%[\]-]{0,40}?(?:e-?mail|passw(?:or)?d|pwd|first_?name|last_?name|full_?name|surname))(?:%5D|\])?=)[^&#;]+/gi;
// A phone only where there is one, as mobile=1 says something else.
const PHONE = /([?&#;](?:[\w.%[\]-]{0,40}?phone(?:_?number)?|mobile|msisdn|tel|whatsapp)(?:%5D|\])?=)([^&#;]+)/gi;

export function cleanAddress(address: string): string {
  // Nothing before the path is anyone's.
  const site = /^[a-z][a-z0-9+.-]{0,20}:\/\/[^/?#]*/i.exec(address)?.[0] ?? "";
  return (
    site +
    address
      .slice(site.length)
      .replace(NAMED, `$1${HIDDEN}`)
      .replace(PHONE, (all, name: string, value: string) =>
        value.replace(/%\w\w|\D/g, "").length >= 6 ? `${name}${HIDDEN}` : all,
      )
      .replace(EMAIL, HIDDEN)
  );
}

type Props = Record<string, unknown>;
const ADDRESSES = new Set(["url", "path", "search", "referrer", "title", "href"]);
const each = (o: unknown, may: (key: string, value: string) => boolean): unknown =>
  o && typeof o === "object" && !Array.isArray(o)
    ? Object.fromEntries(
        Object.entries(o).map(([k, v]) => [k, typeof v === "string" && may(k, v) ? cleanAddress(v) : v]),
      )
    : o;

// An event's addresses, wherever it says one. What a site sends as an email on purpose is not touched.
export function cleanEvent<T extends { context?: Props | undefined; properties?: Props | undefined }>(e: T): T {
  const { page, campaign } = e.context ?? {};
  return {
    ...e,
    ...((page !== undefined || campaign !== undefined) && {
      context: {
        ...e.context,
        ...(page !== undefined && { page: each(page, () => true) }),
        ...(campaign !== undefined && { campaign: each(campaign, () => true) }),
      },
    }),
    ...(e.properties && { properties: each(e.properties, (k, v) => ADDRESSES.has(k) || /^https?:\/\//i.test(v)) }),
  };
}
