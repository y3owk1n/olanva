import { count, plural } from "@/lib/format";
import { money, percent, share, useReturning, type Bought, type Model, type Only } from "@/lib/insights";

// Fewer than this and one buyer more or less swings the share.
const ENOUGH = 20;

// B324: what first-time buyers brought against those who came back, and how many do come back.
export function ComeBack({ days, model, only }: { days: string; model: Model; only: Only }) {
  const r = useReturning(days, model, only).data;
  if (!r || !(r.first.orders + r.again.orders)) return null;
  const top = Math.max(r.first.sales, r.again.sales, 1);
  const w = r.within.findLast((x) => x.of >= ENOUGH);
  const row = (name: string, x: Bought) => (
    <li>
      <div className="flex items-baseline justify-between gap-4">
        <span className="font-medium">{name}</span>
        <span className="font-semibold tabular-nums">{money(x.sales, r.currency)}</span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-r-sm bg-secondary">
        <div className="h-full rounded-r-sm bg-flow" style={{ width: `${Math.max(0, (x.sales / top) * 100)}%` }} />
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">
        {plural(x.orders, "order")} from {plural(x.people, "buyer")}
        {x.orders > 0 && `, ${money(x.sales / x.orders, r.currency)} each`}
      </p>
    </li>
  );
  return (
    <section aria-labelledby="come-back" className="rounded-xl border bg-card p-5 md:p-6">
      <h2 id="come-back" className="text-xl font-semibold">
        Do buyers come back?
      </h2>
      <p className="mt-2 mb-5 text-sm text-muted-foreground">
        {w ? (
          <>
            <span className="font-medium text-foreground">{percent(share(w.came, w.of))}</span> buy again within{" "}
            {w.days} days
            {r.typical !== null && r.typical >= 1 && `, usually after ${plural(Math.round(r.typical), "day")}`}.
          </>
        ) : (
          `Once ${ENOUGH} buyers have had 30 days to come back, this says how many do.`
        )}
      </p>
      <ul className="grid gap-5" aria-label="First and later orders">
        {row("First order", r.first)}
        {row("Came back", r.again)}
      </ul>
      {r.unknown.orders > 0 && (
        <p className="mt-5 text-xs text-muted-foreground">
          {count(r.unknown.orders)} more {r.unknown.orders === 1 ? "order doesn't" : "orders don't"} say who bought.
        </p>
      )}
    </section>
  );
}
