import { type Policy, granted } from "@olanva/consent";
import { clientIp, parseCookies, vendorCookies, within } from "@olanva/cookies";
import { type Family, type Source, published } from "@olanva/intake";
import type { Event } from "@olanva/spec";
import type { Context } from "hono";
import { isbot } from "isbot";
import { countryOf } from "./country.js";
import { type Deps, peerOf } from "./deps.js";
import { clicksOf, idCookie, readCookies, sessionOf, touch } from "./identity.js";

// B330: the domain this site's cookies are shared on. Only for a page posting to its own site, as the
// browser says it is, since one set for another domain is dropped.
export function domainOf(c: Context, families: Family[]): string | undefined {
  const name =
    c.req.header("sec-fetch-site") === "same-origin" ? URL.parse(c.req.header("origin") ?? "")?.hostname : undefined;
  return name === undefined ? undefined : families.find((f) => f.hosts.includes(name))?.domain;
}

export const gpcOn = (c: Context) => c.req.header("sec-gpc") === "1";

// GPC is the visitor opting out of what gpc.deny names (B54, D31).
export const withGpc = (policy: Policy, signals: Record<string, any> = {}) => ({
  ...signals,
  gpc: true,
  optedOut: [...new Set([...(Array.isArray(signals["optedOut"]) ? signals["optedOut"] : []), ...policy.gpc.deny])],
});

// A browser batch: GPC applied to each event's consent (B54), and the session and click ids
// of the identity cookie on the events that carry its id (B6, B10). The response refreshes
// the cookie (B5). Returns the visitor's latest answer when the page still goes by an older, wider one.
export async function fromBrowser(
  deps: Deps,
  c: Context,
  source: Source,
  events: (Event & { messageId: string })[],
): Promise<string[] | undefined> {
  const { policy, families } = await published(deps, source.workspaceId);
  const gpc = gpcOn(c);
  const domain = domainOf(c, families);
  const { id, consent, clear, others } = readCookies(c.req.header("cookie"), domain);
  const now = deps.now().getTime();
  const seen = id && consent?.p.includes(policy.identity.purpose) ? touch(id, now) : undefined;
  const clicks = seen && consent!.p.includes(policy.identity.clickIds.purpose) ? clicksOf(seen, now) : undefined;
  // The request's context, as fromRequest takes it for a backend (B20).
  const ip = clientIp((n) => c.req.header(n), peerOf(c), deps.ip);
  const userAgent = c.req.header("user-agent");
  const cookies = vendorCookies(parseCookies(c.req.header("cookie")));
  const request = {
    ...(ip && { ip }),
    ...(userAgent && { userAgent }),
    ...(Object.keys(cookies).length && { cookies }),
  };
  const country = countryOf((n) => c.req.header(n), ip);
  let narrower: string[] | undefined;
  // Events are otherwise kept as sent (B2).
  for (const e of events) {
    if (Object.keys(request).length) e.context = { ...request, ...(e.context as object) };
    if (country)
      e.context = {
        ...e.context,
        location: { country, ...((e.context as { location?: object } | undefined)?.location ?? {}) },
      };
    const ctx = e.context as Record<string, any> | undefined;
    if (Array.isArray(ctx?.["consent"]?.purposes)) {
      const { at: _, ...c } = ctx!["consent"];
      const said = granted(policy, c.purposes, gpc);
      // B55: withdrawn since, on another page. One in another tab, or brought back by the back button, still
      // says what was so when it loaded. A yes that never got here waits for the next page, which says it again.
      const since = consent && !(Date.parse(e.timestamp ?? "") < consent.t) ? consent.p : said;
      const purposes = said.filter((p) => since.includes(p));
      if (purposes.length < said.length) narrower = since;
      // When the visitor gave this answer, from ol_consent, so a CMP replaying a stored answer on
      // a later page does not outdate a newer choice made elsewhere (D31).
      const at = consent && consent.p.join() === purposes.join() ? new Date(consent.t).toISOString() : undefined;
      ctx!["consent"] = { ...c, purposes, ...(gpc && { signals: withGpc(policy, c.signals) }), ...(at && { at }) };
    }
    if (seen && e.anonymousId === seen.a && !ctx?.["ephemeral"])
      e.context = { ...ctx, session: sessionOf(seen), ...clicks };
    // From the SDK (it always sends consent), an id the browser did not send back as ol_id was
    // never kept (cookies blocked, or a proxy that drops them). It is the page's own and not a
    // visitor (B5, B134). Other clients keep their own ids.
    else if (ctx?.["consent"] && e.anonymousId && !ctx["ephemeral"]) e.context = { ...ctx, ephemeral: true };
  }
  if (!seen) return narrower;
  c.header("set-cookie", idCookie(seen, domain), { append: true });
  // Moved from the host alone to the shared domain. Another id there waits for the page's next answer,
  // which joins the two, and the consent kept there is moved then too.
  if (!others.length) for (const v of clear) if (v.startsWith("ol_id=")) c.header("set-cookie", v, { append: true });
  return narrower;
}

// B315: whose events count for nothing: a crawler, a monitor or a script, which has no money to spend,
// and the workspace's own people at an address it named.
export function leftOut(deps: Deps, c: Context, source: Source): "bots" | "own" | undefined {
  if (deps.dropBots && isbot(c.req.header("user-agent") ?? "bot")) return "bots";
  const ip = source.ignore.length ? clientIp((n) => c.req.header(n), peerOf(c), deps.ip) : undefined;
  return ip && within(ip, source.ignore) ? "own" : undefined;
}
