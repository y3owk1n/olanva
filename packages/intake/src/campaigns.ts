import { connectors } from "@olanva/catalogue";
import { decryptSecrets } from "@olanva/config";
import { type Db, adCosts, connections, inWorkspace, sources } from "@olanva/db";
import type { SourceEvent } from "@olanva/plugin-kit";
import { and, desc, eq, isNull } from "drizzle-orm";

// What an ad's campaign was, so one busy ad is asked about once.
const known = new Map<string, { id: string; name: string } | null>();

const SOON = 3_000;

// B355: the campaign of each event's ad, asked of the platform whose costs are connected. One that
// can't be told in a moment goes without, as the vendor is waiting for an answer.
export async function withCampaigns(
  db: Db,
  ws: string,
  list: SourceEvent[],
  opts: { secretKey?: Buffer | undefined; fetch: typeof fetch; now: Date },
): Promise<SourceEvent[]> {
  const out: SourceEvent[] = [];
  for (const e of list) {
    const { ad, ...rest } = e;
    if (!ad) {
      out.push(rest);
      continue;
    }
    if (ad.campaign) {
      const [cost] = await inWorkspace(db, ws, (tx) =>
        tx
          .select({ name: adCosts.campaign })
          .from(adCosts)
          .where(
            and(eq(adCosts.workspaceId, ws), eq(adCosts.platform, ad.platform), eq(adCosts.campaignId, ad.campaign!)),
          )
          .orderBy(desc(adCosts.day))
          .limit(1),
      );
      out.push({
        ...rest,
        context: {
          ...rest.context,
          campaign: {
            ...(rest.context?.["campaign"] as object | undefined),
            id: ad.campaign,
            ...(cost && { name: cost.name }),
          },
        },
      });
      continue;
    }
    if (!ad.id) {
      out.push(rest);
      continue;
    }
    const key = `${ws}\n${ad.platform}\n${ad.id}`;
    let found = known.get(key);
    if (found === undefined) {
      const asked = await ask(db, ws, { platform: ad.platform, id: ad.id }, opts).catch(() => undefined);
      found = asked ?? null;
      if (known.size > 5_000) known.clear();
      // A platform that couldn't be asked just now is asked again next time.
      if (asked) known.set(key, asked);
    }
    const campaign = (rest.context?.["campaign"] ?? {}) as Record<string, unknown>;
    out.push(
      found
        ? { ...rest, context: { ...rest.context, campaign: { ...campaign, name: found.name, id: found.id } } }
        : rest,
    );
  }
  return out;
}

async function ask(
  db: Db,
  ws: string,
  ad: { platform: string; id: string },
  opts: { secretKey?: Buffer | undefined; fetch: typeof fetch; now: Date },
) {
  if (!opts.secretKey) return undefined;
  const rows = await inWorkspace(db, ws, (tx) =>
    tx
      .select({ module: sources.module, settings: sources.settings, secrets: connections.secrets })
      .from(sources)
      .innerJoin(
        connections,
        and(
          eq(connections.workspaceId, sources.workspaceId),
          eq(connections.name, sources.connection),
          isNull(connections.deletedAt),
        ),
      )
      .where(and(eq(sources.workspaceId, ws), isNull(sources.removedAt), isNull(sources.pausedAt))),
  );
  for (const r of rows) {
    const module = connectors[r.module ?? ""];
    if (module?.kind !== "costs" || module.platform !== ad.platform || !module.campaignOf) continue;
    const soon: typeof fetch = (url, init) => opts.fetch(url, { ...init, signal: AbortSignal.timeout(SOON) });
    const found = await module
      .campaignOf(ad.id, {
        settings: module.settings.parse(r.settings),
        secrets: decryptSecrets(opts.secretKey, r.secrets),
        now: opts.now,
        fetch: soon,
      })
      .catch(() => undefined);
    if (found) return found;
  }
  return undefined;
}
