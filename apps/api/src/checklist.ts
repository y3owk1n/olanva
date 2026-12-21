import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { configSchema } from "@fluxwren/config";
import { asSystem, checklist, drafts, hashSecret, installLinks, sources, workspaces, type Tx } from "@fluxwren/db";
import { detectPlatform, PLATFORMS, recipe, snippet, type Platform } from "@fluxwren/recipes";
import { STANDARD_EVENTS } from "@fluxwren/spec";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { need, type ApiDeps, type Env } from "./context.js";
import { published } from "./drafts.js";

const HOUR = 3_600_000;
const LINK_DAYS = 7;
// The checklist row that marks setup complete.
const COMPLETE = "complete";

type Item = {
  id: string;
  half: "engineer" | "marketer";
  title: string;
  missing: string;
  stale: string;
  // When the item was last true, or null.
  // since bounds the lookback (7 days before now).
  evidence: (tx: Tx, ws: string, conversion: string, since: Date, now: Date) => Promise<Date | null>;
  // How recent the evidence must be to count as still true.
  freshMs: number;
  // Listed only when this holds, or once ticked.
  applies?: (tx: Tx, ws: string, catalogue: ApiDeps["catalogue"]) => Promise<boolean>;
};

const latest = async (tx: Tx, q: ReturnType<typeof sql>): Promise<Date | null> => {
  const r = await tx.execute<{ at: Date | string | null }>(q);
  const at = r.rows[0]?.at;
  return at ? new Date(at) : null;
};

// The items steps 3 to 7 can tick (B170). Later steps add theirs. Evidence looks back
// 7 days. An item ticked earlier keeps its tick and its last seen time.
const ITEMS: Item[] = [
  {
    id: "page",
    half: "engineer",
    title: "Page events arrive through the site's own path",
    missing: "No page event through the site's own /_e/ path yet. Add the tag to every page and forward /_e/ to the collector with the recipe for your platform. A site on plain http never ticks this, because browsers only report the origin over https.",
    stale: "No page events in the last hour.",
    freshMs: HOUR,
    // Only through the site's own /_e/ path, which the browser reports as same-origin.
    evidence: (tx, ws, _, since) =>
      latest(tx, sql`select max(e.received_at) as at from events e join sources s on s.id = e.source_id where e.workspace_id = ${ws} and e.received_at > ${since} and s.type = 'browser' and e.type = 'page' and (e.own_origin or s.collect_host is not null)`),
  },
  {
    id: "identity",
    half: "engineer",
    title: "Visitors keep their id once they consent",
    missing: "No browser event carries the fw_id visitor id yet. It is set when a visitor grants the identity purpose, and needs the /_e/ path to pass cookies both ways.",
    stale: "No browser events with a kept visitor id in the last day.",
    freshMs: 24 * HOUR,
    // The collector adds a session only from the fw_id cookie.
    evidence: (tx, ws, _, since) =>
      latest(tx, sql`select max(e.received_at) as at from events e join sources s on s.id = e.source_id where e.workspace_id = ${ws} and e.received_at > ${since} and s.type = 'browser' and not e.ephemeral and e.body->'context'->'session'->>'id' is not null`),
  },
  {
    id: "consent",
    half: "marketer",
    title: "The consent banner's answers arrive",
    missing: "No consent answer has arrived from a page yet. Pick your consent banner on the Consent page, or have your own banner call fluxwren.consent().",
    stale: "No browser events with a consent answer in the last day.",
    freshMs: 24 * HOUR,
    // Only once a consent item is published: before that the page grants nothing on its own.
    evidence: async (tx, ws, _, since) => {
      if (!(await published(tx, ws)).config.consent) return null;
      return latest(tx, sql`select max(e.received_at) as at from events e join sources s on s.id = e.source_id where e.workspace_id = ${ws} and e.received_at > ${since} and s.type = 'browser' and e.body->'context'->'consent'->'signals'->>'cmp' is not null`);
    },
  },
  {
    id: "server",
    half: "engineer",
    title: "Server events can be matched to the visitor",
    missing: "Server events don't carry the visitor's IP address and browser yet, so ad platforms can't match them. Send them from inside the visitor's request with fluxwren.fromRequest(request).",
    stale: "No server event in the last hour came with the visitor's IP address and browser.",
    freshMs: HOUR,
    evidence: (tx, ws, _, since) =>
      latest(
        tx,
        sql`select max(e.received_at) as at from events e join sources s on s.id = e.source_id where e.workspace_id = ${ws} and e.received_at > ${since} and s.type = 'server' and e.body->'context'->>'ip' is not null and e.body->'context'->>'userAgent' is not null`,
      ),
  },
  {
    id: "linked",
    half: "engineer",
    title: "An identify links a web visitor to an email",
    missing: "No identify has linked a site visitor to an email yet. Call fluxwren.identify with the email when a visitor signs up or sends a form, or name the email field in a codeless form rule.",
    stale: "No identify linked a visitor to an email in the last week.",
    freshMs: 7 * 24 * HOUR,
    // The identify's profile, or the one it later merged into, has both.
    evidence: (tx, ws, _, since) =>
      latest(
        tx,
        sql`select max(e.received_at) as at from events e join profiles p on p.workspace_id = e.workspace_id and p.id = e.profile_id
            where e.workspace_id = ${ws} and e.received_at > ${since} and e.type = 'identify'
            and exists (select 1 from identifiers i where i.workspace_id = ${ws} and i.profile_id = coalesce(p.merged_into, p.id) and i.type = 'anonymous_id')
            and exists (select 1 from identifiers i where i.workspace_id = ${ws} and i.profile_id = coalesce(p.merged_into, p.id) and i.type = 'email')`,
      ),
  },
  {
    id: "standard",
    half: "engineer",
    title: "The site sends standard events",
    missing: "No event with a standard name yet. Name events as the standard vocabulary does, such as Order Completed, Product Added or Lead Created, so ad destinations map them to their own events without overrides.",
    stale: "No standard event in the last day.",
    freshMs: 24 * HOUR,
    evidence: (tx, ws, _, since) =>
      latest(tx, sql`select max(received_at) as at from events where workspace_id = ${ws} and received_at > ${since} and name in ${sql`(${sql.join(STANDARD_EVENTS.map((n) => sql`${n}`), sql`, `)})`}`),
  },
  {
    id: "pair",
    half: "engineer",
    title: "Each main conversion counts once from the site and the server",
    missing: "The main conversion hasn't arrived from both the site and the server as one event yet, so it may be counted twice. Give both copies the same id, such as the order id, with the dedupKey option.",
    stale: "No conversion arrived from both the site and the server in the last day.",
    freshMs: 24 * HOUR,
    evidence: (tx, ws, conversion, since) =>
      latest(
        tx,
        sql`select max(at) as at from (select max(e.received_at) as at from events e join sources s on s.id = e.source_id where e.workspace_id = ${ws} and e.received_at > ${since} and e.name = ${conversion} group by e.event_id having count(distinct s.type) = 2) p`,
      ),
  },
  {
    id: "tested",
    half: "marketer",
    title: "A destination took a test event",
    missing: "No destination has taken a test event yet. Open a destination and send a test, which shows what the tool said before anything goes live.",
    stale: "",
    freshMs: Number.POSITIVE_INFINITY,
    applies: testable,
    // A test send a vendor test mode took, from the audit log. A webhook's goes to its live URL.
    evidence: (tx, ws, _, since) =>
      latest(tx, sql`select max(at) as at from audit_log where workspace_id = ${ws} and at > ${since} and action = 'destination.test' and (detail->>'ok')::boolean and detail->>'mode' is distinct from 'marked'`),
  },
  {
    id: "published",
    half: "marketer",
    title: "A destination is published",
    missing: "No destination is published yet. Add one under Destinations and publish.",
    stale: "The published config has no enabled destination.",
    freshMs: Number.POSITIVE_INFINITY,
    evidence: async (tx, ws, _, __, now) => {
      const { config } = await published(tx, ws);
      return Object.values(config.destinations).some((d) => d.enabled) ? now : null;
    },
  },
];

// A destination in the draft or the published config whose vendor takes test sends.
// A webhook's test goes to its live URL, so it is not a vendor test mode.
async function testable(tx: Tx, ws: string, catalogue: ApiDeps["catalogue"]): Promise<boolean> {
  const [d] = await tx.select({ body: drafts.body }).from(drafts).where(eq(drafts.workspaceId, ws));
  const configs = [(await published(tx, ws)).config, ...(d ? [configSchema.parse(d.body)] : [])];
  const vendorTest = (m: string) => ![undefined, "marked"].includes(catalogue[m]?.testMode);
  return configs.some((c) => Object.values(c.destinations).some((x) => vendorTest(x.module)));
}

export async function evaluate(tx: Tx, ws: string, now: Date, catalogue: ApiDeps["catalogue"]) {
  const [w] = await tx.select({ kind: workspaces.kind }).from(workspaces).where(eq(workspaces.id, ws));
  const conversion = w?.kind === "leads" ? "Lead Created" : "Order Completed";
  const saved = new Map((await tx.select().from(checklist).where(eq(checklist.workspaceId, ws))).map((r) => [r.item, r]));
  // B174: once complete, it stays complete. An item listed later is a warning.
  const wasComplete = saved.get(COMPLETE)?.satisfiedAt != null;
  const items = [];
  for (const item of ITEMS) {
    if (item.applies && !saved.get(item.id)?.satisfiedAt && !(await item.applies(tx, ws, catalogue))) continue;
    const seen = await item.evidence(tx, ws, conversion, new Date(now.getTime() - 7 * 24 * HOUR), now);
    const prev = saved.get(item.id);
    const satisfiedAt = prev?.satisfiedAt ?? (seen ? now : null);
    const lastSeenAt = seen ?? prev?.lastSeenAt ?? null;
    await tx
      .insert(checklist)
      .values({ workspaceId: ws, item: item.id, satisfiedAt, lastSeenAt })
      .onConflictDoUpdate({ target: [checklist.workspaceId, checklist.item], set: { satisfiedAt, lastSeenAt } });
    const done = satisfiedAt !== null;
    const ok = lastSeenAt !== null && now.getTime() - lastSeenAt.getTime() <= item.freshMs && (item.id !== "published" || seen !== null);
    items.push({
      id: item.id,
      half: item.half,
      title: item.title.replace("main conversion", conversion),
      done,
      ok,
      lastSeenAt,
      // B171: what is missing. B174: what stopped being true.
      ...(done ? {} : { missing: item.missing }),
      ...(done && !ok ? { warning: item.stale } : {}),
      ...(!done && wasComplete ? { warning: item.missing } : {}),
    });
  }
  const complete = wasComplete || items.every((i) => i.done);
  if (complete && !wasComplete) await tx.insert(checklist).values({ workspaceId: ws, item: COMPLETE, satisfiedAt: now, lastSeenAt: now }).onConflictDoNothing();
  return { conversion, complete, items };
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function detect(origin: string | undefined): Promise<Platform | undefined> {
  if (!origin || !/^https?:\/\//.test(origin)) return undefined;
  try {
    const res = await fetch(origin, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(3000) });
    return detectPlatform(res.headers);
  } catch {
    return undefined;
  }
}

export function checklistRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();

  w.get("/checklist", async (c) => c.json(await c.get("ws")((tx) => evaluate(tx, c.get("member").workspaceId, deps.now(), deps.catalogue))));

  // B171: a link for the engineer, with the platform detected from the site when not given.
  w.post("/install-links", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(c.req.raw, z.object({ platform: z.enum(Object.keys(PLATFORMS) as [Platform, ...Platform[]]).optional() }));
    const site = await c.get("ws")((tx) => tx.select({ origins: sources.origins }).from(sources).where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.type, "browser"))));
    const platform = b.platform ?? (await detect(site[0]?.origins[0]));
    const token = randomBytes(24).toString("base64url");
    const now = deps.now();
    const expiresAt = new Date(now.getTime() + LINK_DAYS * 24 * HOUR);
    await c.get("ws")(async (tx) => {
      await tx.insert(installLinks).values({ workspaceId: m.workspaceId, hash: hashSecret(token), platform: platform ?? null, createdBy: c.get("actor").email, createdAt: now, expiresAt });
      await audit(tx, m.workspaceId, c.get("actor"), now, "install-link.create", platform ?? null);
    });
    return c.json({ url: `${deps.publicUrl.replace(/\/$/, "")}/install/${token}`, platform: platform ?? null, expiresAt }, 201);
  });
  return w;
}

// B172: the install page, public, with write keys and never a secret.
export function installPage(deps: ApiDeps) {
  const app = new Hono();
  app.get("/install/:token", async (c) => {
    const now = deps.now();
    const found = await asSystem(deps.db, async (tx) => {
      const [link] = await tx.select().from(installLinks).where(eq(installLinks.hash, hashSecret(c.req.param("token"))));
      if (!link) return undefined;
      const [ws] = await tx.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, link.workspaceId));
      const srcs = await tx.select({ name: sources.name, type: sources.type, writeKey: sources.writeKey, origins: sources.origins, auth: sources.auth, collectHost: sources.collectHost }).from(sources).where(eq(sources.workspaceId, link.workspaceId));
      const list = await evaluate(tx, link.workspaceId, now, deps.catalogue);
      return { link, name: ws!.name, srcs, list };
    });
    const page = (status: 200 | 404 | 410, title: string, html: string) =>
      c.html(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escape(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:3rem auto;padding:0 1rem;color:#1c1917}pre{background:#f5f5f4;padding:1rem;overflow:auto;border-radius:6px;font-size:13px}h2{margin-top:2rem}li.done{color:#15803d}</style></head><body>${html}</body></html>`,
        status,
        { "cache-control": "no-store", "referrer-policy": "no-referrer" },
      );
    if (!found) return page(404, "Link not found", "<h1>This link does not exist</h1><p>Ask for a new install link in Fluxwren.</p>");
    if (found.link.expiresAt.getTime() < now.getTime()) return page(410, "Link expired", "<h1>This link has expired</h1><p>Install links last 7 days. Ask for a new one in Fluxwren.</p>");
    const platform = found.link.platform as Platform | null;
    const browser = found.srcs.filter((s) => s.type === "browser");
    // A server source that takes the write key alone has no secret, so its key is one and stays off the page.
    const server = found.srcs.filter((s) => s.type === "server" && s.auth === "secret");
    const keyOnly = found.srcs.filter((s) => s.type === "server" && s.auth === "writeKey");
    const hosted = browser.filter((s) => s.collectHost);
    const recipeHtml = (p: Platform) => `<h3>${escape(PLATFORMS[p].title)}: <code>${escape(PLATFORMS[p].file)}</code></h3><pre>${escape(recipe(p, deps.collectorUrl))}</pre>`;
    const html = [
      `<h1>Install Fluxwren on ${escape(found.name)}</h1>`,
      `<p>Your marketing team sent this page. It has everything needed to install tracking and holds no secrets. It works until ${found.link.expiresAt.toUTCString()}.</p>`,
      `<h2>What is still missing</h2><ul>${found.list.items
        .filter((i) => i.half === "engineer")
        .map((i) => `<li class="${i.done ? "done" : ""}">${i.done ? "Done" : "To do"}: ${escape(i.title)}${i.missing ? `. ${escape(i.missing)}` : ""}</li>`)
        .join("")}</ul>`,
      // B229: a site that can't forward a path gets a DNS record for its subdomain instead.
      ...(hosted.length < browser.length || browser.length === 0
        ? [
            `<h2>1. Forward /_e/ to the collector</h2>`,
            deps.collectorUrl ? `<p>The collector is at <code>${escape(deps.collectorUrl)}</code>.</p>` : `<p>Replace <code>https://collector.internal</code> with your collector's address.</p>`,
            platform ? recipeHtml(platform) : (Object.keys(PLATFORMS) as Platform[]).map(recipeHtml).join(""),
          ]
        : [`<h2>1. Point the subdomain at the collector</h2>`]),
      ...hosted.map((s) => {
        const to = deps.collectorUrl ? new URL(deps.collectorUrl).hostname : "your collector's address";
        const type = /^[\d.]+$/.test(to) ? "A" : "CNAME";
        return `<p>${escape(s.name)} collects on <code>${escape(s.collectHost!)}</code>, as its site can't forward a path. Add the DNS record <code>${type} ${escape(s.collectHost!.split(".")[0]!)} ${escape(to)}</code>, give the collector an HTTPS certificate for ${escape(s.collectHost!)}, and pass the Host header through to it. A site with a Content-Security-Policy allows ${escape(s.collectHost!)} in script-src and connect-src.</p>`;
      }),
      `<h2>2. Add the tag to every page</h2>`,
      ...browser.map((s) => `<p>For ${escape(s.name)} (${s.origins.map(escape).join(", ")}):</p><pre>${escape(snippet(s.writeKey, s.collectHost ? `https://${s.collectHost}` : undefined))}</pre>`),
      server.length
        ? `<h2>3. Send server events</h2>${server
            .map(
              (s) =>
                `<p>For ${escape(s.name)}, with <code>@fluxwren/server</code>. The secret was shown once when the source was made. Keep it in your server's environment, never in a page.</p><pre>${escape(
                  `import { createFluxwren } from "@fluxwren/server";\n\nexport const fluxwren = createFluxwren({\n  endpoint: "${deps.collectorUrl ?? "https://collector.internal"}",\n  writeKey: "${s.writeKey}",\n  secret: process.env.FLUXWREN_SECRET,\n  workspaceId: "${found.link.workspaceId}",\n});\n\n// In a request handler, so the event carries the visitor's context:\nawait fluxwren.fromRequest(request).track("${found.list.conversion}", { order_id }, { dedupKey: order_id });`,
                )}</pre>`,
            )
            .join("")}`
        : "",
      ...keyOnly.map((s) => `<p>${escape(s.name)} takes events with its write key alone, so the key is not shown here. Ask your Fluxwren admin for it.</p>`),
    ].join("\n");
    return page(200, `Install Fluxwren on ${found.name}`, html);
  });
  return app;
}
