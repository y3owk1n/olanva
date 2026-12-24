import { granted } from "@olanva/consent";
import { asSystem, ingestQueue } from "@olanva/db";
import { uuidv7 } from "@olanva/ids";
import { MAX_DEPTH, deeper, mended, published } from "@olanva/intake";
import type { Hono } from "hono";
import { z } from "zod";
import { domainOf, gpcOn, withGpc } from "./browser.js";
import { type Deps, authenticate, readJson, tooMany, turnedAway } from "./deps.js";
import {
  consentCookie,
  cookie,
  idCookie,
  readCookies,
  sessionOf,
  touch,
  withClicks,
  withClicksOf,
} from "./identity.js";
import { openPass, passOf } from "./sites.js";

const consentSchema = z.object({
  writeKey: z.string(),
  // Without them the page asks what was last answered.
  purposes: z.array(z.string().max(40)).max(50).optional(),
  signals: z
    .record(z.string(), z.unknown())
    .refine((s) => !deeper(s, MAX_DEPTH), "nested too deep")
    .transform((s) => mended(s) as typeof s)
    .optional(),
  // The landing URL's click ids (B10).
  clickIds: z.record(z.string(), z.string().max(500)).optional(),
  // What a link from another of the business's domains carried (B330).
  from: z.string().max(8000).optional(),
  // The person signed out, so whoever is here next is someone else (B358).
  fresh: z.boolean().optional(),
});

export function consentRoutes(app: Hono, deps: Deps): void {
  const { db } = deps;
  // The page's consent answer (D5). Sets ol_consent on a change (B13), and ol_id while
  // identity is granted (B5), which it clears on a denial.
  app.post("/v1/consent", async (c) => {
    const parsed = consentSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "invalid consent", issues: parsed.error.issues }, 400);
    const source = await authenticate(deps, c.req.raw, parsed.data.writeKey);
    if (!source || source.type !== "browser") return c.json({ error: "unknown write key" }, 401);
    if (!source.origins.includes(c.req.header("origin") ?? "")) {
      await turnedAway(deps, source, c.req.header("origin"));
      return c.json({ error: "origin not allowed for this source" }, 403);
    }
    const { policy, version, families, clicks: kept } = await published(deps, source.workspaceId);
    const domain = domainOf(c, families);
    const now = deps.now().getTime();
    const { id, consent, clear, others } = readCookies(c.req.header("cookie"), domain);
    // B55: a page brought back by the back button, where another may have taken an answer since.
    if (!parsed.data.purposes) return c.json({ purposes: consent?.p });
    const purposes = granted(policy, parsed.data.purposes, gpcOn(c));
    for (const v of clear) c.header("set-cookie", v, { append: true });
    const same = consent?.p.join() === purposes.join();
    // The same answer keeps when it was given, wherever it is kept from now on.
    if (!same || consent!.d !== domain)
      c.header("set-cookie", consentCookie(same ? consent! : { p: purposes, t: now, cv: String(version) }, domain), {
        append: true,
      });

    const allowed = purposes.includes(policy.identity.purpose);
    // B330: they came from another of the business's domains, where they have an id already.
    const { fresh } = parsed.data;
    const from =
      allowed && !fresh && parsed.data.from && deps.secretKey
        ? openPass(deps.secretKey, source.workspaceId, parsed.data.from, now)
        : undefined;
    const known = fresh ? undefined : id && from ? withClicksOf(id, from) : (id ?? from);
    const sameAs =
      allowed && known ? [...new Set([...others, ...(from ? [from.a] : [])])].filter((a) => a !== known.a) : [];

    // D31: a known visitor's changed answer reaches their profile even if no event follows, as when a
    // denial clears ol_id. So does another id of theirs, at once, as a cookie saying so could be
    // written over by a page still leaving. The router applies it and sends it nowhere.
    const signals: Record<string, any> = gpcOn(c) ? withGpc(policy, parsed.data.signals) : (parsed.data.signals ?? {});
    if (
      (known && sameAs.length) ||
      (!same && id && (signals["answered"] === true || signals["optedOut"]?.length > 0))
    ) {
      const over = tooMany(deps, c, source, 1);
      if (over) return over;
      const eventId = uuidv7();
      const at = same ? { at: new Date(consent!.t).toISOString() } : {};
      await asSystem(db, (tx) =>
        tx.insert(ingestQueue).values({
          workspaceId: source.workspaceId,
          sourceId: source.id,
          eventId,
          receivedAt: deps.now(),
          body: {
            type: "consent",
            messageId: eventId,
            anonymousId: (known ?? id)!.a,
            timestamp: deps.now().toISOString(),
            context: { consent: { purposes, signals, ...at }, ...(sameAs.length && { sameAs }) },
          },
          ownOrigin: null,
        }),
      );
    }
    if (!allowed) {
      if (id) c.header("set-cookie", cookie("ol_id", "", 0, domain), { append: true });
      return c.json({ purposes, anonymousId: null, session: null });
    }
    // Minted here, never the page's ephemeral id (D5).
    const clicks = purposes.includes(policy.identity.clickIds.purpose);
    const seen = withClicks(
      touch(known ?? { a: uuidv7() }, now),
      fresh ? {} : (parsed.data.clickIds ?? {}),
      kept,
      clicks,
      now,
    );
    c.header("set-cookie", idCookie(seen, domain), { append: true });
    const pass =
      families.length > 1 && deps.secretKey ? { pass: passOf(deps.secretKey, source.workspaceId, seen, now) } : {};
    return c.json({ purposes, anonymousId: seen.a, session: sessionOf(seen) ?? null, ...pass });
  });
}
