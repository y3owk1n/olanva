import { access, asSystem, sources } from "@olanva/db";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import type { Hono } from "hono";
import type { Deps } from "./deps.js";
import { cookie } from "./identity.js";

// collect.shop.com gives shop.com. An address or a bare name keeps its cookies host only.
function parentDomain(host: string): string | undefined {
  const name = host.replace(/:\d+$/, "");
  const labels = name.split(".");
  if (labels.length < 3 || /^[\d.]+$/.test(name) || name.includes("[")) return undefined;
  return labels.slice(1).join(".");
}

export function hostRoutes(app: Hono, deps: Deps): void {
  const { db } = deps;
  // D4, B229: a browser source's own subdomain, for a site that can't forward a path. Only there
  // does the collector answer another origin, and only the source's own sites. Cookies set there
  // go to the parent domain, so the site's server reads them too.
  // The whole set is read every 30 seconds, as the host comes from the request.
  let hosts: { at: number; origins: Map<string, string[]> } | undefined;
  const viaHost = async (host: string) => {
    if (!hosts || deps.now().getTime() - hosts.at >= 30_000) {
      const rows = await asSystem(db, (tx) =>
        tx
          .select({ host: sources.collectHost, origins: sources.origins })
          .from(sources)
          .where(and(isNotNull(sources.collectHost), isNull(sources.removedAt), eq(sources.type, "browser"))),
      );
      hosts = { at: deps.now().getTime(), origins: new Map(rows.map((r) => [r.host!, r.origins])) };
    }
    return hosts.origins.get(host);
  };
  app.use("/v1/*", async (c, next) => {
    const origin = c.req.header("origin");
    const host = (c.req.header("x-forwarded-host") ?? c.req.header("host") ?? "").toLowerCase();
    if (!origin || !host || !(await viaHost(host))?.includes(origin)) return next();
    const cors = { "access-control-allow-origin": origin, "access-control-allow-credentials": "true", vary: "Origin" };
    if (c.req.method === "OPTIONS")
      return c.body(null, 204, {
        ...cors,
        "access-control-allow-methods": "POST",
        "access-control-allow-headers": "content-type, authorization",
        "access-control-max-age": "600",
      });
    await next();
    for (const [k, v] of Object.entries(cors)) c.res.headers.set(k, v);
    const domain = parentDomain(host);
    const set = c.res.headers.getSetCookie();
    if (domain && set.length) {
      c.res.headers.delete("set-cookie");
      for (const v of set) c.res.headers.append("set-cookie", `${v}; Domain=${domain}`);
    }
  });
}
