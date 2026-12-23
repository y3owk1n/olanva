import { Link } from "react-router";
import { useConnectors } from "@/pages/source";
import { useSources } from "@/pages/sources";
import { mayUse } from "@/lib/api";
import { count, plural } from "@/lib/format";
import { money, percent, share, useHeard, type Model, type Only, type Performance, type Side } from "@/lib/insights";
import { can, useWorkspace } from "@/lib/workspace";

// Clicks that name nobody.
const BLIND = new Set(["Direct", "Not known"]);

// B347: what buyers say brought them, beside what their clicks say. Neither is made to fit the other.
export function HowTheyHeard({
  p,
  days,
  model,
  view,
  only,
}: {
  p: Performance;
  days: string;
  model: Model;
  view: Side;
  only: Only;
}) {
  const { ws } = useWorkspace();
  const r = useHeard(days, model, view, only).data;
  if (!r) return null;
  if (!r.answered) return ws.shared || Object.keys(only).length ? null : <Ask p={p} />;
  const top = r.rows[0]!.people;
  const of = p.kind === "leads" ? "lead" : "order";
  return (
    <section aria-labelledby="heard" className="rounded-xl border bg-card p-5 md:p-6">
      <h2 id="heard" className="text-xl font-semibold">
        What they say brought them
      </h2>
      <p className="mt-1 mb-5 text-sm text-muted-foreground">
        {plural(r.answered, "answer")} from {plural(r.of, of)}. Clicks can&apos;t see a podcast, a creator or a friend,
        so where the two differ, both can be right.
      </p>
      <ul aria-label="What they say brought them" className="grid gap-x-10 gap-y-5 md:grid-cols-2">
        {r.rows.map((x) => (
          <li key={x.answer} className="min-w-0">
            <div className="flex items-baseline justify-between gap-4">
              <span className="truncate font-medium">{x.answer}</span>
              <span className="shrink-0 tabular-nums">
                <span className="font-semibold">{count(x.people)}</span>
                {x.sales > 0 && (
                  <span className="ml-2 text-sm text-muted-foreground">{money(x.sales, r.currency)}</span>
                )}
              </span>
            </div>
            <div className="mt-1.5 h-2 overflow-hidden rounded-r-sm bg-secondary">
              <div className="h-full rounded-r-sm bg-flow" style={{ width: `${(x.people / top) * 100}%` }} />
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              Their clicks say{" "}
              {x.clicks
                .slice(0, 3)
                .map(
                  (c) => `${c.channel === "Not known" ? "nothing" : c.channel} ${percent(share(c.people, x.people))}`,
                )
                .join(", ")}
            </p>
          </li>
        ))}
      </ul>
      {r.more > 0 && (
        <p className="mt-5 text-xs text-muted-foreground">{plural(r.more, "more answer")} given by fewer people.</p>
      )}
    </section>
  );
}

// Offered once enough sales come from nowhere a click can tell.
function Ask({ p }: { p: Performance }) {
  const { ws } = useWorkspace();
  const manage = can(ws, "manage");
  const sources = useSources().data;
  const connector = useConnectors().data?.find((c) => c.name === "how-heard");
  const blind = p.channels.filter((c) => BLIND.has(c.channel)).reduce((n, c) => n + c.orders, 0);
  if (
    !manage ||
    !sources ||
    !connector ||
    !mayUse(connector, ws.id) ||
    sources.some((s) => s.module === "how-heard") ||
    p.totals.orders < 10 ||
    share(blind, p.totals.orders) < 0.25
  )
    return null;
  return (
    <p className="rounded-xl border border-dashed px-5 py-4 text-sm text-muted-foreground">
      Clicks can&apos;t say what brought {percent(share(blind, p.totals.orders))} of your{" "}
      {p.kind === "leads" ? "leads" : "orders"}.{" "}
      <Link
        to="../sources?add=how-heard"
        relative="path"
        className="font-medium text-foreground underline underline-offset-4"
      >
        Ask buyers how they heard about you
      </Link>
      , and see it here beside the clicks.
    </p>
  );
}
