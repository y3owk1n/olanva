import { createHash, randomBytes } from "node:crypto";
import { clientIp } from "@olanva/cookies";
import { asSystem, inWorkspace, shortLinkDays, shortLinks } from "@olanva/db";
import { eq, sql } from "drizzle-orm";
import type { Hono } from "hono";
import { isbot } from "isbot";
import { type Deps, peerOf } from "./deps.js";

export function linkRoutes(app: Hono, deps: Deps): void {
  const { db } = deps;
  // B325: a short link, sent on to its page. What an ad platform added to the address goes along, as the
  // click id is what credits the ad. A click that can't be counted still gets where it was going.
  app.get("/l/:code", async (c) => {
    const headers = { "cache-control": "no-store", "x-robots-tag": "noindex" };
    const code = c.req.param("code").toLowerCase();
    const [link] = /^[a-z0-9]{4,20}$/.test(code)
      ? await asSystem(db, (tx) =>
          tx
            .select({ id: shortLinks.id, ws: shortLinks.workspaceId, to: shortLinks.to, other: shortLinks.other })
            .from(shortLinks)
            .where(eq(shortLinks.code, code)),
        )
      : [];
    if (!link) return c.text("This link isn't in use any more.", 404, headers);
    // B335: one of two pages. The same person gets the same one by where and what they ask with, which is
    // worked out each time and kept nowhere, so there is nothing to ask their consent for.
    const who = `${clientIp((n) => c.req.header(n), peerOf(c), deps.ip) ?? randomBytes(8).toString("hex")}\n${c.req.header("user-agent") ?? ""}\n${c.req.header("accept-language") ?? ""}`;
    const arm = link.other && createHash("sha256").update(`${code}\n${who}`).digest()[0]! & 1 ? "b" : "a";
    const page = arm === "b" ? link.other! : link.to;
    const to = new URL(page);
    for (const [k, v] of new URL(c.req.url).searchParams) if (!to.searchParams.has(k)) to.searchParams.append(k, v);
    if (link.other) to.searchParams.set("ol_test", `${code}.${arm}`);
    if (c.req.method === "GET" && !(deps.dropBots && isbot(c.req.header("user-agent") ?? "bot"))) {
      const day = deps.now().toISOString().slice(0, 10);
      await inWorkspace(db, link.ws, (tx) =>
        tx
          .insert(shortLinkDays)
          .values({ workspaceId: link.ws, linkId: link.id, day, clicks: 1 })
          .onConflictDoUpdate({
            target: [shortLinkDays.linkId, shortLinkDays.day],
            set: { clicks: sql`${shortLinkDays.clicks} + 1` },
          }),
      ).catch((err) => console.error("a short link's click was not counted", err));
    }
    // With nothing to add, the address goes as it was written, as reading it can change its spelling. A header
    // can't hold other letters, such as é, so an address with one goes as a browser would ask for it.
    const whole = link.other || new URL(c.req.url).search || !/^[!-~]+$/.test(page);
    return c.body(null, 302, { ...headers, location: whole ? to.href : page });
  });
}
