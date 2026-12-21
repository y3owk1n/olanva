// The demo shop on :8070, as pnpm dev runs it. It serves the page with the first browser
// source's write key, passes /_e/ to the collector as a site's own path would, and answers
// /hook for the seeded webhook destination.
import { readFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { asSystem, connect, sources } from "@fluxwren/db";
import { asc, eq } from "drizzle-orm";

const db = connect(process.env["DATABASE_URL"]!);
const collector = new URL(process.env["FW_COLLECTOR_URL"] ?? "http://localhost:8082");
const page = readFileSync(new URL("index.html", import.meta.url), "utf8");
// Open to other machines only when the console is.
const host = new URL(process.env["FW_PUBLIC_URL"] ?? "http://localhost").hostname;
const local = host === "localhost" || host === "127.0.0.1";

createServer(async (req, res) => {
  if (req.url === "/hook") {
    req.resume();
    req.on("end", () => res.writeHead(200).end());
    return;
  }
  if (req.url?.startsWith("/_e/")) {
    const headers = { ...req.headers, host: collector.host, "x-forwarded-for": req.socket.remoteAddress ?? "" };
    const up = request({ host: collector.hostname, port: collector.port, path: req.url.slice(3), method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", () => res.writeHead(502).end());
    req.pipe(up);
    return;
  }
  const [web] = await asSystem(db, (tx) => tx.select({ key: sources.writeKey }).from(sources).where(eq(sources.type, "browser")).orderBy(asc(sources.createdAt)).limit(1));
  if (!web) return res.writeHead(503, { "content-type": "text/plain" }).end("No browser source yet. Run pnpm dev once to seed one.");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page.replace("{{writeKey}}", web.key));
}).listen(8070, local ? "127.0.0.1" : "0.0.0.0");
