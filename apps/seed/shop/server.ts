// The demo sites on :8070, as pnpm dev runs them: a plant shop with a landing page, a company that sells to
// companies and a swimming school that sells to people. Each is a client of its own (src/clients.ts) and uses
// that client's write key, or the shop's where there is only one. They pass /_e/ to the collector, as a
// site's own path would. /hook answers for the seeded webhook destination, and /desk is each business's own
// server, saying what its till or CRM would.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, request as plain, type IncomingMessage } from "node:http";
import { request as secure } from "node:https";
import { asSystem, connect, hashSecret, newSecret, newWriteKey, pageTests, shortLinks, sources } from "@olanva/db";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { DEMOS, demoOf, FRONT_DESK } from "../src/clients.ts";

const db = connect(process.env["DATABASE_URL"]!);
const collector = new URL(process.env["OLANVA_COLLECTOR_URL"] ?? "http://localhost:8082");
const publicUrl = new URL(process.env["OLANVA_PUBLIC_URL"] ?? "http://localhost:5173");
// Who the demos' WhatsApp links open. A number kept for examples unless given one, so nobody is written to.
const CHAT = (process.env["DEMO_WHATSAPP"] ?? "").replace(/\D/g, "") || "12025550123";
const HTML = "text/html; charset=utf-8";
const JS = "text/javascript; charset=utf-8";
const FILES: Record<string, [file: string, type: string]> = {
  "/": ["shop.html", HTML],
  "/spring": ["spring.html", HTML],
  "/spring-b": ["spring.html", HTML],
  "/company": ["company.html", HTML],
  "/school": ["school.html", HTML],
  "/demo.js": ["demo.js", JS],
  "/shop.js": ["shop.js", JS],
  "/demo.css": ["demo.css", "text/css; charset=utf-8"],
};
const request = collector.protocol === "https:" ? secure : plain;
// Open to other machines only when the console is. With https something in front answers for both.
const local = ["localhost", "127.0.0.1"].includes(publicUrl.hostname) || publicUrl.protocol === "https:";

// The client whose site a path is on, with the key of its website.
async function clientAt(pathname: string) {
  const demo = DEMOS.find((d) => d.path !== "/" && pathname.startsWith(d.path)) ?? DEMOS[0]!;
  const ws = (await demoOf(db, demo)) ?? (await demoOf(db, DEMOS[0]!));
  if (!ws) return undefined;
  const [web] = await asSystem(db, (tx) =>
    tx
      .select({ key: sources.writeKey })
      .from(sources)
      .where(and(eq(sources.workspaceId, ws), eq(sources.type, "browser"), isNull(sources.removedAt)))
      .orderBy(asc(sources.createdAt))
      .limit(1),
  );
  return web && { ws, key: web.key };
}

// The way in for the business's own server, with a secret this process made, as a kept one is never shown.
const desks = new Map<string, Promise<string>>();
const deskOf = (ws: string) => desks.get(ws) ?? desks.set(ws, openDesk(ws)).get(ws)!;
async function openDesk(ws: string): Promise<string> {
  const secret = newSecret();
  const key = await asSystem(db, async (tx) => {
    const [had] = await tx
      .update(sources)
      .set({ secretHash: hashSecret(secret) })
      .where(and(eq(sources.workspaceId, ws), eq(sources.name, FRONT_DESK)))
      .returning({ key: sources.writeKey });
    if (had) return had.key;
    const own = newWriteKey();
    await tx
      .insert(sources)
      .values({ workspaceId: ws, name: FRONT_DESK, type: "server", writeKey: own, secretHash: hashSecret(secret) });
    return own;
  });
  return `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}`;
}
type Said = {
  does?: string;
  email?: string;
  user?: string;
  visitor?: string;
  order?: string;
  value?: number;
  currency?: string;
};
const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : "");
// What the business says happened, as its own system would word it.
function deskEvent(b: Said) {
  const [value, currency] = [Number(b.value) || 0, text(b.currency) || "USD"];
  const money = { value, currency };
  const who = b.email ? { traits: { email: text(b.email) } } : {};
  // Whose it is, by the id the business knows them by, or else the browser's.
  const whose = b.user ? { userId: text(b.user) } : { anonymousId: text(b.visitor) || randomUUID() };
  const said = {
    refund: { event: "Order Refunded", properties: { order_id: text(b.order), ...money } },
    store: {
      event: "Order Completed",
      properties: { order_id: `S-${Date.now().toString(36).toUpperCase()}`, ...money },
      context: { ...who, offline: "store" },
    },
    qualified: { event: "Lead Qualified", properties: { stage: "salesqualifiedlead" }, context: who },
    won: { event: "Deal Won", properties: money, context: who },
  }[text(b.does)];
  return said && { ...whose, ...said };
}
const read = async (req: IncomingMessage) => {
  let s = "";
  for await (const part of req) if ((s += String(part)).length > 10_000) throw new Error("too long");
  return JSON.parse(s) as Said & { path?: string };
};

createServer(async (req, res) => {
  const { pathname } = new URL(req.url ?? "/", "http://demo");
  if (pathname === "/hook") {
    req.resume();
    req.on("end", () => res.writeHead(200).end());
    return;
  }
  if (pathname.startsWith("/_e/")) {
    const headers = { ...req.headers, host: collector.host, "x-forwarded-for": req.socket.remoteAddress ?? "" };
    const up = request(
      { host: collector.hostname, port: collector.port, path: req.url!.slice(3), method: req.method, headers },
      (r) => {
        // A browser drops a Secure cookie on plain http, unless the host is localhost. A real site is on
        // https, so only the demo takes the word out, or each page would be a new visitor.
        const cookies =
          req.headers["x-forwarded-proto"] === "https"
            ? undefined
            : r.headers["set-cookie"]?.map((v) => v.replace(/;\s*Secure/i, ""));
        res.writeHead(r.statusCode ?? 502, { ...r.headers, ...(cookies && { "set-cookie": cookies }) });
        r.pipe(res);
      },
    );
    up.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    req.pipe(up);
    return;
  }
  // The id cookie is out of a page's reach, so forgetting a visitor happens here. The console's own
  // cookies share this host, and stay.
  if (pathname === "/forget") {
    res.writeHead(204, { "set-cookie": ["ol_id", "ol_consent"].map((c) => `${c}=; Path=/; Max-Age=0`) }).end();
    return;
  }
  if (pathname === "/desk" && req.method === "POST") {
    try {
      const b = await read(req);
      const event = deskEvent(b);
      const client = await clientAt(text(b.path) || "/");
      if (!event || !client) return res.writeHead(400).end();
      const id = randomUUID();
      const tell = async () =>
        fetch(new URL("/v1/batch", collector), {
          method: "POST",
          headers: { authorization: await deskOf(client.ws), "content-type": "application/json" },
          body: JSON.stringify({
            batch: [{ type: "track", messageId: id, timestamp: new Date().toISOString(), ...event }],
          }),
        });
      let r = await tell();
      // The collector keeps a key it has just seen for a moment, and this one may be new.
      for (let i = 0; r.status === 401 && i < 8; i++) {
        await new Promise((go) => setTimeout(go, 1500));
        r = await tell();
      }
      if (!r.ok) process.stderr.write(`the collector refused the front desk: ${r.status} ${await r.text()}\n`);
      return res.writeHead(r.ok ? 200 : 502, { "content-type": "application/json" }).end(JSON.stringify({ id }));
    } catch (err) {
      process.stderr.write(`the demo's front desk: ${err instanceof Error ? err.message : String(err)}\n`);
      return res.writeHead(502).end();
    }
  }
  // Each page of the company and the school has an address of its own, and one file draws them.
  const file =
    FILES[pathname] ?? FILES[/^\/(company|school)\/[a-z-]+$/.exec(pathname) ? pathname.split("/", 2).join("/") : ""];
  if (!file)
    return res
      .writeHead(404, { "content-type": "text/plain" })
      .end("No such page. The shop is at /, the company at /company and the school at /school.");
  // Read each time, so an edit shows on reload.
  const page = readFileSync(new URL(file[0], import.meta.url), "utf8");
  if (file[1] !== HTML) return res.writeHead(200, { "content-type": file[1], "cache-control": "no-store" }).end(page);
  const client = await clientAt(pathname);
  if (!client)
    return res
      .writeHead(503, { "content-type": "text/plain" })
      .end("No browser source yet. Run pnpm demos to fill the demo clients.");
  // The poster's code, when its page test is still running.
  const [poster] = await asSystem(db, (tx) =>
    tx
      .select({ code: shortLinks.code })
      .from(pageTests)
      .innerJoin(shortLinks, eq(shortLinks.id, pageTests.linkId))
      .where(and(eq(pageTests.workspaceId, client.ws), isNull(pageTests.endedAt)))
      .orderBy(desc(pageTests.startedAt))
      .limit(1),
  );
  res.writeHead(200, { "content-type": HTML, "cache-control": "no-store" }).end(
    page
      .replaceAll("{{writeKey}}", client.key)
      .replaceAll("{{whatsapp}}", CHAT)
      .replaceAll(
        "{{poster}}",
        poster ? `/_e/l/${poster.code}` : "/spring?utm_source=poster&utm_medium=qr&utm_campaign=spring-window",
      )
      .replaceAll("{{arm}}", pathname === "/spring-b" ? "b" : "a")
      .replaceAll("{{console}}", `${publicUrl.origin}/w/${client.ws}`),
  );
}).listen(8070, local ? "127.0.0.1" : "0.0.0.0");
