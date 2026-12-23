import { fromProfile } from "@olanva/people";
import { desc, eq } from "drizzle-orm";
import {
  comesFrom,
  configSchema,
  diff,
  eventKey,
  eventsOf,
  payloadFor,
  publicSettings,
  ruleFor,
  type Config,
  type DestinationConfig,
} from "@olanva/config";
import type { Prepared } from "@olanva/plugin-kit";
import { drafts, events, sources, type Tx } from "@olanva/db";
import type { ApiDeps } from "./context.js";
import { published } from "./published.js";

const SHOWN = 100;
// The recent events searched for matches, newest first.
const SCANNED = 2000;

type Side = { skip: string } | { payload: unknown; issues: { field: string; message: string }[] } | null;

async function side(
  deps: ApiDeps,
  tx: Tx,
  ws: string,
  d: DestinationConfig | undefined,
  body: Record<string, unknown>,
  at: {
    receivedAt: Date;
    country: string | null;
    currency: string | null;
    profileId: string | null;
    name: string;
    type: string;
  },
): Promise<Side> {
  if (!d) return null;
  const module = deps.catalogue[d.module];
  if (!d.enabled || !ruleFor({ ...d, events: eventsOf(d, module) }, eventKey(body)) || !comesFrom(d, body, at))
    return null;
  // A warehouse sends no payload. It loads the raw log (D34).
  if (module?.warehouse || module?.audience) return null;
  const parsed = module ? publicSettings(module, d.settings) : undefined;
  const settings = parsed?.success ? parsed.data : undefined;
  if (!module || settings === undefined) return { skip: "settings are incomplete" };
  // What the worker adds from the profile, so the preview shows what will be sent (B185).
  const full = await fromProfile(tx, module, {
    workspaceId: ws,
    profileId: at.profileId,
    body: body as never,
    receivedAt: at.receivedAt,
  });
  return (await payloadFor(module, d, full, settings, at)) as Prepared;
}

// B126: for each destination the draft changes, what its last matching events would send under
// the published config and under the draft. B136: with validate's issues. Nothing is sent.
export async function preview(deps: ApiDeps, tx: Tx, ws: string) {
  const pub = await published(tx, ws);
  const [row] = await tx.select().from(drafts).where(eq(drafts.workspaceId, ws));
  const draft: Config = row ? configSchema.parse(row.body) : pub.config;
  const names = [
    ...new Set(
      diff(pub.config, draft)
        .map((c) => c.item)
        .filter((i) => i.startsWith("destinations."))
        .map((i) => i.slice("destinations.".length)),
    ),
  ];
  const recent = names.length
    ? await tx
        .select({
          eventId: events.eventId,
          body: events.body,
          receivedAt: events.receivedAt,
          country: sources.country,
          currency: sources.currency,
          name: sources.name,
          type: sources.type,
          profileId: events.profileId,
        })
        .from(events)
        .innerJoin(sources, eq(sources.id, events.sourceId))
        .where(eq(events.workspaceId, ws))
        .orderBy(desc(events.receivedAt))
        .limit(SCANNED)
    : [];
  const out = [];
  for (const name of names) {
    const before = pub.config.destinations[name];
    const after = draft.destinations[name];
    const shown = [];
    let issues = 0;
    for (const e of recent) {
      if (shown.length >= SHOWN) break;
      const body = e.body as Record<string, unknown>;
      const [p, d] = [await side(deps, tx, ws, before, body, e), await side(deps, tx, ws, after, body, e)];
      if (!p && !d) continue;
      if (d && "issues" in d) issues += d.issues.length;
      shown.push({ eventId: e.eventId, event: eventKey(body), receivedAt: e.receivedAt, published: p, draft: d });
    }
    out.push({ name, module: (after ?? before)!.module, issues, events: shown });
  }
  return { destinations: out };
}
