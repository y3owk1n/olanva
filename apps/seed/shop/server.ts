// The demo sites on :8070, as pnpm dev runs them: a plant shop, a company that sells to companies
// and a swimming school that sells to people, both through a form. All use the first browser source's write key and pass /_e/ to the collector, as a
// site's own path would. /hook answers for the seeded webhook destination.
import { readFileSync } from "node:fs";
import { createServer, request as plain } from "node:http";
import { request as secure } from "node:https";
import { asSystem, connect, sources } from "@olanva/db";
import { asc, eq } from "drizzle-orm";

const db = connect(process.env["DATABASE_URL"]!);
const collector = new URL(process.env["OLANVA_COLLECTOR_URL"] ?? "http://localhost:8082");
const publicUrl = new URL(process.env["OLANVA_PUBLIC_URL"] ?? "http://localhost:5173");
// Who the demos' WhatsApp links open. A number kept for examples unless given one, so nobody is written to.
const CHAT = (process.env["DEMO_WHATSAPP"] ?? "").replace(/\D/g, "") || "12025550123";
const HTML = "text/html; charset=utf-8";
const FILES: Record<string, [file: string, type: string]> = {
  "/": ["shop.html", HTML],
  "/company": ["company.html", HTML],
  "/school": ["school.html", HTML],
  "/demo.js": ["demo.js", "text/javascript; charset=utf-8"],
  "/demo.css": ["demo.css", "text/css; charset=utf-8"],
};
const request = collector.protocol === "https:" ? secure : plain;
// Open to other machines only when the console is. With https something in front answers for both.
const local = ["localhost", "127.0.0.1"].includes(publicUrl.hostname) || publicUrl.protocol === "https:";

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
  const file = FILES[pathname];
  if (!file)
    return res
      .writeHead(404, { "content-type": "text/plain" })
      .end("No such page. The shop is at /, the company at /company and the school at /school.");
  // Read each time, so an edit shows on reload.
  const text = readFileSync(new URL(file[0], import.meta.url), "utf8");
  if (file[1] !== HTML) return res.writeHead(200, { "content-type": file[1], "cache-control": "no-store" }).end(text);
  const [web] = await asSystem(db, (tx) =>
    tx
      .select({ key: sources.writeKey, ws: sources.workspaceId })
      .from(sources)
      .where(eq(sources.type, "browser"))
      .orderBy(asc(sources.createdAt))
      .limit(1),
  );
  if (!web)
    return res
      .writeHead(503, { "content-type": "text/plain" })
      .end("No browser source yet. Run pnpm dev once to seed one.");
  res
    .writeHead(200, { "content-type": HTML, "cache-control": "no-store" })
    .end(
      text
        .replaceAll("{{writeKey}}", web.key)
        .replaceAll("{{whatsapp}}", CHAT)
        .replaceAll("{{console}}", `${publicUrl.origin}/w/${web.ws}`),
    );
}).listen(8070, local ? "127.0.0.1" : "0.0.0.0");
