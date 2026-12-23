import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { browserParts, catalogue } from "@olanva/catalogue";
import { browserPlan, pageRules } from "@olanva/config";
import { type Db, inWorkspace, sources } from "@olanva/db";
import { published, shared, sourceOf } from "@olanva/intake";
import { and, eq, isNull } from "drizzle-orm";
import type { Hono } from "hono";
import type { Deps } from "./deps.js";

// The SDK core. The script reads its write key and path from its own src (B8).
const sdk = readFileSync(fileURLToPath(import.meta.resolve("@olanva/browser/sdk.js")), "utf8");

const tagger = readFileSync(fileURLToPath(import.meta.resolve("@olanva/browser/tagger.js")), "utf8");

// Prebuilt browser parts by file, read once (D16). Each is in its own package, a plugin's at a
// path of its version, so an upgrade reads the new file (D30).
const partCache = new Map<string, string>();

function part(module: string): string {
  const path = browserParts.get(module);
  if (!path) throw new Error(`${module} has no browser part`);
  let js = partCache.get(path);
  if (js === undefined) {
    js = readFileSync(path, "utf8");
    partCache.set(path, js);
  }
  return js;
}

// B202: the hidden form fields the workspace's CRM sources read the visitor's id from. A HubSpot
// form names its input by the property. A Salesforce form may name it otherwise (formField).
async function visitorFields(db: Db, workspaceId: string): Promise<string[]> {
  const rows = await inWorkspace(db, workspaceId, (tx) =>
    tx
      .select({ settings: sources.settings })
      .from(sources)
      .where(and(eq(sources.workspaceId, workspaceId), isNull(sources.removedAt), eq(sources.type, "connector"))),
  );
  const named = rows.map((r) => {
    const s = (r.settings ?? {}) as Record<string, unknown>;
    return s["visitorProperty"] ?? s["formField"] ?? s["visitorField"];
  });
  return [...new Set(named.filter((v): v is string => typeof v === "string" && v !== ""))];
}

export function scriptRoutes(app: Hono, deps: Deps): void {
  const { db } = deps;
  // The script for a write key, or nothing for one nobody has. Every page of a site asks for it, so it
  // is put together and compressed once for all who ask within a moment.
  type Script = { body: string; zipped: Buffer; etag: string; at: number };
  const scripts = new Map<string, Script>();
  const scriptOf = async (key: string): Promise<Script | undefined> => {
    const had = scripts.get(key);
    if (had && performance.now() - had.at < deps.cacheMs) return had;
    const source = await sourceOf(deps, key);
    if (!source) return undefined;
    // Without the client none of the site's pixels load either (B345).
    if (source.pausedAt) {
      const body = "/* olanva: paused */\n";
      return { body, zipped: gzipSync(body), etag: '"paused"', at: performance.now() };
    }
    // The parts this source's published destinations run on the page, then the core (B11, B120).
    const { config: published_, policy, families, pages, carry, clicks } = await published(deps, source.workspaceId);
    const plugins = source.type === "browser" ? pages : [];
    const destinations = source.type === "browser" ? browserPlan(published_, catalogue) : [];
    const parts = [...new Set([...destinations, ...plugins].map((d) => d.module))].map(part);
    const rules = source.type === "browser" ? pageRules(published_) : [];
    const formFields = source.type === "browser" ? await visitorFields(db, source.workspaceId) : [];
    const config = JSON.stringify(
      JSON.stringify({
        workspaceId: source.workspaceId,
        destinations,
        consent: policy,
        rules,
        formFields,
        clicks,
        ...(carry.length && { carry }),
        ...(plugins.length && { plugins }),
        ...(families.length > 1 && { sites: families.map((f) => f.hosts) }),
        ...(source.currency && { currency: source.currency }),
      }),
    );
    const body = [...parts, sdk.replace(/(["'`])%%OLANVA_CONFIG%%\1/, () => config)].join("\n");
    const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`;
    const at = performance.now();
    const made = had?.etag === etag ? { ...had, at } : { body, zipped: gzipSync(body), etag, at };
    scripts.set(key, made);
    return made;
  };
  app.get("/v1/sdk.js", async (c) => {
    const key = c.req.query("k") ?? "";
    const type = { "content-type": "text/javascript; charset=utf-8" };
    const script = await shared(deps, `script ${key}`, () => scriptOf(key));
    if (!script) return c.body(`/* olanva: unknown write key ${JSON.stringify(key)} */\n`, 404, type);
    // Short enough that a publish reaches pages within B120's 60 seconds.
    const headers = { ...type, "cache-control": "public, max-age=30", etag: script.etag, vary: "accept-encoding" };
    if (c.req.header("if-none-match") === script.etag) return c.body(null, 304, headers);
    if (/\bgzip\b/.test(c.req.header("accept-encoding") ?? ""))
      return c.body(new Uint8Array(script.zipped), 200, { ...headers, "content-encoding": "gzip" });
    return c.body(script.body, 200, headers);
  });

  // B163, B167: loaded by sdk.js in place of the client while a tab holds a tagger session.
  app.get("/v1/tagger.js", (c) =>
    c.body(tagger, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=300" }),
  );
}
