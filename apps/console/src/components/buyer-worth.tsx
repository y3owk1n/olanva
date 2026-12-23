import { count, plural } from "@/lib/format";
import { money, useWorth, type Model } from "@/lib/insights";

// Fewer than this and one big spender is the average.
const ENOUGH = 10;

// B351: a channel whose buyers spend little at first can still bring the best ones.
export function BuyerWorth({ model }: { model: Model }) {
  const r = useWorth(model).data;
  const rows = r?.rows.filter((x) => x.buyers >= ENOUGH && x.channel !== "Not known") ?? [];
  if (!r?.within || rows.length < 2) return null;
  const each = rows.map((x) => ({ ...x, first: x.first / x.buyers, later: x.later / x.buyers }));
  const top = Math.max(...each.map((x) => x.first + x.later), 1);
  return (
    <section aria-labelledby="worth" className="rounded-xl border bg-card p-5 md:p-6">
      <h2 id="worth" className="text-xl font-semibold">
        What a buyer goes on to spend
      </h2>
      <p className="mt-1 mb-4 text-sm text-muted-foreground">
        Each buyer&apos;s first {r.within} days, by what brought their first order. Over the past year, whatever days
        are picked above.
      </p>
      <div className="mb-4 flex gap-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-xs bg-flow" aria-hidden /> First order
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-xs bg-flow/40" aria-hidden /> After it
        </span>
      </div>
      <ul className="grid gap-4" aria-label="What a buyer goes on to spend">
        {each.map((x) => (
          <li key={x.channel}>
            <div className="mb-1.5 flex items-baseline justify-between gap-4">
              <span className="min-w-0 truncate font-medium">{x.channel}</span>
              <span className="shrink-0 font-semibold">{money(x.first + x.later, r.currency)}</span>
            </div>
            <div aria-hidden className="flex h-2 gap-0.5 overflow-hidden rounded-r-sm bg-secondary">
              <div className="h-full bg-flow" style={{ width: `${(Math.max(x.first, 0) / top) * 100}%` }} />
              <div
                className="h-full rounded-r-sm bg-flow/40"
                style={{ width: `${(Math.max(x.later, 0) / top) * 100}%` }}
              />
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              {money(x.first, r.currency)} at first{x.later > 0 && `, then ${money(x.later, r.currency)}`}, from{" "}
              {plural(x.buyers, "buyer")}
            </p>
          </li>
        ))}
      </ul>
      {r.buyers - each.reduce((n, x) => n + x.buyers, 0) > 0 && (
        <p className="mt-5 text-xs text-muted-foreground">
          {count(r.buyers - each.reduce((n, x) => n + x.buyers, 0))} more came by channels with too few buyers to say,
          or none known.
        </p>
      )}
    </section>
  );
}
