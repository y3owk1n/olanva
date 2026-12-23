// What every route of the collector works with.
import { createHash, timingSafeEqual } from "node:crypto";
import type { IpOptions } from "@olanva/cookies";
import { inWorkspace } from "@olanva/db";
import { type Intake, type Source, sourceOf } from "@olanva/intake";
import { and, sql } from "drizzle-orm";
import type { Context } from "hono";
import { auth as basicAuth } from "hono/utils/basic-auth";

// ip: which proxies' X-Forwarded-For to believe (OLANVA_TRUSTED_PROXIES).
// secretKey: OLANVA_SECRET_KEY, to read a connector's signing secret (D19).
// cacheMs: how long a source and the published config are taken as unchanged.
// fetch: how an ad's campaign is asked for (B355).
// dropBots: leave out what bots send. Off, so a test's own browser counts.
// perSource: the most events a second one source may send this process, over any ten seconds. None by default.
export type IngestOptions = {
  now?: () => Date;
  ip?: IpOptions;
  secretKey?: Buffer;
  cacheMs?: number;
  perSource?: number;
  dropBots?: boolean;
  fetch?: typeof fetch;
};

export type Deps = Intake & {
  ip: IpOptions;
  dropBots: boolean;
  fetch: typeof fetch;
  pace?: Pace;
  secretKey?: Buffer;
};

// B303: each source gets so many events a second, and what it doesn't use is saved up for ten seconds,
// so a burst is fine and a runaway loop on one site can't fill the queue for the rest.
export class Pace {
  readonly #left = new Map<string, { n: number; at: number }>();
  constructor(readonly perSecond: number) {}
  // Seconds to wait, or 0 when these may come in.
  wait(source: string, events: number): number {
    const at = performance.now();
    const most = this.perSecond * 10;
    const had = this.#left.get(source) ?? { n: most, at };
    const n = Math.min(most, had.n + ((at - had.at) / 1000) * this.perSecond);
    // A batch larger than could ever be saved up comes in once all of it has been.
    const ok = n >= Math.min(events, most);
    this.#left.set(source, { n: ok ? n - events : n, at });
    return ok ? 0 : Math.max(1, Math.ceil((Math.min(events, most) - n) / this.perSecond));
  }
}

// The TCP peer under @hono/node-server. Absent in app.request tests.
export const peerOf = (c: Context): string | undefined => {
  const env = c.env as
    | {
        incoming?: { socket?: { remoteAddress?: string } };
        server?: { incoming?: { socket?: { remoteAddress?: string } } };
      }
    | undefined;
  return (env?.server ?? env)?.incoming?.socket?.remoteAddress;
};

function sha256(s: string): Buffer {
  return createHash("sha256").update(s).digest();
}

export async function authenticate(deps: Deps, req: Request, bodyWriteKey: unknown): Promise<Source | undefined> {
  const creds = basicAuth(req);
  const writeKey = creds?.username || (typeof bodyWriteKey === "string" ? bodyWriteKey : undefined);
  if (!writeKey) return undefined;
  // The write key is what tells us the workspace, so this lookup spans them.
  const source = await sourceOf(deps, writeKey);
  // A connector's events come only through its own route, never by write key (D27).
  if (!source || source.type === "connector") return undefined;
  if (source.type === "server" && source.auth === "secret") {
    if (!source.secretHash || !creds?.password) return undefined;
    if (!timingSafeEqual(sha256(creds.password), Buffer.from(source.secretHash, "hex"))) return undefined;
  }
  return source;
}

export function tooMany(deps: Deps, c: Context, source: Source, events: number): Response | undefined {
  const wait = deps.pace?.wait(source.id, events) ?? 0;
  return wait
    ? c.json({ error: "this source is sending too many events" }, 429, { "retry-after": String(wait) })
    : undefined;
}

// Bodies come as JSON whatever the content type (analytics.js sends text/plain).
export async function readJson(c: Context): Promise<unknown> {
  return c.req.json().catch(() => undefined);
}

// B276: a site with the tag whose address isn't on the list, kept so its owner is told and not left
// wondering. The key is public and an Origin can be made up, so each is written at most once a
// minute, and a source keeps the first 20.
const TURNED = 20;

const told = new Map<string, number>();

export async function turnedAway(deps: Deps, source: Source, origin: string | undefined): Promise<void> {
  const site = origin && origin.length <= 200 && /^https?:\/\//.test(origin) ? URL.parse(origin)?.origin : undefined;
  if (!site) return;
  const now = deps.now();
  const key = `${source.id} ${site}`;
  if (now.getTime() - (told.get(key) ?? -Infinity) < 60_000) return;
  if (told.size >= 1000) told.clear();
  told.set(key, now.getTime());
  await inWorkspace(deps.db, source.workspaceId, (tx) =>
    tx.execute(sql`insert into source_rejections (workspace_id, source_id, reason, count, last_seen_at)
      select ${source.workspaceId}, ${source.id}, ${`site ${site}`}, 1, ${now.toISOString()}::timestamptz
      where exists (select 1 from source_rejections where source_id = ${source.id} and reason = ${`site ${site}`}) or (select count(*) from source_rejections where source_id = ${source.id} and reason like 'site %') < ${TURNED}
      on conflict (source_id, reason) do update set count = source_rejections.count + 1, last_seen_at = excluded.last_seen_at`),
  );
}
