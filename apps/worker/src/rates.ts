import { lt, sql } from "drizzle-orm";
import { asSystem, fxRates, type Db } from "@olanva/db";

// D39: the European Central Bank's reference rates, free and with no key. One file has the last 90
// days, the other every day since 1999, read once.
const RECENT = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml";
const ALL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.xml";
const DAY = 86_400_000;
const KEEP_DAYS = 3 * 365;

export type Rate = { day: string; currency: string; perEur: string };
export function parseRates(xml: string): Rate[] {
  const out: Rate[] = [];
  for (const m of xml.matchAll(/<Cube time=["'](\d{4}-\d{2}-\d{2})["']>([\s\S]*?)<\/Cube>/g))
    for (const c of m[2]!.matchAll(/currency=["']([A-Z]{3})["'] rate=["'](\d+(?:\.\d+)?)["']/g))
      if (Number(c[2]) > 0) out.push({ day: m[1]!, currency: c[1]!, perEur: c[2]! });
  return out;
}

// Adds the days not known yet. A rate once written stays, so a total never moves. url is a mirror
// with the same two files' format, or off.
export async function refreshRates(deps: {
  db: Db;
  now: () => Date;
  fetch?: typeof fetch;
  url?: string | undefined;
}): Promise<number> {
  if (deps.url === "off") return 0;
  const [{ first }] = (
    await asSystem(deps.db, (tx) =>
      tx.execute<{ first: string | null }>(sql`select min(day)::text as first from fx_rates`),
    )
  ).rows as [{ first: string | null }];
  const all = !first || Date.parse(first) > deps.now().getTime() - 120 * DAY;
  const url = deps.url || (all ? ALL : RECENT);
  const res = await (deps.fetch ?? fetch)(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`exchange rates: ${url} answered ${res.status}`);
  const oldest = new Date(deps.now().getTime() - KEEP_DAYS * DAY).toISOString().slice(0, 10);
  const rates = parseRates(await res.text()).filter((r) => r.day >= oldest);
  if (!rates.length) throw new Error(`exchange rates: ${url} had none to read`);
  return asSystem(deps.db, async (tx) => {
    let added = 0;
    for (let i = 0; i < rates.length; i += 2000)
      added +=
        (
          await tx
            .insert(fxRates)
            .values(rates.slice(i, i + 2000))
            .onConflictDoNothing()
        ).rowCount ?? 0;
    await tx.delete(fxRates).where(lt(fxRates.day, oldest));
    return added;
  });
}

// Asked for again three hours after it worked, and at the next turn when it did not.
export function rateReader(deps: Parameters<typeof refreshRates>[0]): () => Promise<void> {
  let next = 0;
  return async () => {
    if (deps.now().getTime() < next) return;
    await refreshRates(deps);
    next = deps.now().getTime() + 3 * 3_600_000;
  };
}
