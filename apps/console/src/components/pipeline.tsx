import { Link } from "react-router";
import { Cable } from "lucide-react";
import { Button } from "@/components/ui/button";
import { count } from "@/lib/format";
import { spanOf, money, percent, share, type Performance } from "@/lib/insights";
import { cn } from "@/lib/utils";

// Light to dark as a lead gets closer to money.
const STAGES = [
  { key: "orders", label: "Leads", tone: "bg-flow/25" },
  { key: "qualified", label: "Qualified", tone: "bg-flow/55" },
  { key: "won", label: "Won", tone: "bg-flow" },
] as const;

// B251: each channel's leads, with how many were worth it. A long pale bar is a busy channel
// that sells nothing.
// helped: leads each had a visit in and got no credit for (B350).
export function Pipeline({ p, helped = [] }: { p: Performance; helped?: { channel: string; sales: number }[] }) {
  const also = (channel: string) => helped.find((x) => x.channel === channel)?.sales;
  const crm = p.totals.qualified > 0 || p.totals.won > 0;
  const rows = p.channels.filter((c) => c.orders || c.qualified || c.won);
  const top = Math.max(1, ...rows.map((c) => Math.max(c.orders, c.qualified, c.won)));
  // Claimed only from ten leads up. Fewer is luck.
  const best = [...rows]
    .filter((c) => c.orders >= 10 && c.channel !== "Not known")
    .sort((a, b) => share(b.won, b.orders) - share(a.won, a.orders))[0];
  if (!rows.length) return <p className="text-muted-foreground">No leads in {spanOf(p)}.</p>;
  return (
    <>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-sm">
        <span>
          {best?.won ? (
            <>
              Your best leads come from <span className="font-semibold">{best.channel}</span>.{" "}
              {percent(share(best.won, best.orders))} of them close.
            </>
          ) : null}
        </span>
        {crm && (
          <span className="flex gap-4 text-xs text-muted-foreground">
            {STAGES.map((s) => (
              <span key={s.key} className="flex items-center gap-1.5">
                <span className={cn("size-2.5 rounded-xs", s.tone)} aria-hidden /> {s.label}
              </span>
            ))}
          </span>
        )}
      </div>
      <ol aria-label="Channels" className="grid gap-4">
        {rows.map((c) => (
          <li key={c.channel} className="grid items-center gap-x-6 gap-y-1.5 sm:grid-cols-[8.5rem_minmax(0,1fr)_7rem]">
            <span
              className={cn("truncate font-medium", c.channel === "Not known" && "text-muted-foreground")}
              title={c.channel === "Not known" ? "People who allowed no id, or never came to the site" : undefined}
            >
              {c.channel}
            </span>
            <span className="grid gap-1">
              <span className="relative block h-6">
                {STAGES.map((s) => (
                  <span
                    key={s.key}
                    aria-hidden
                    className={cn(
                      "absolute inset-y-0 left-0 rounded-r-sm transition-[width] duration-500 ease-out",
                      c.channel === "Not known" ? "bg-muted-foreground/25" : s.tone,
                    )}
                    style={{ width: `${(c[s.key] / top) * 100}%` }}
                  />
                ))}
              </span>
              <span className="text-xs text-muted-foreground">
                {count(c.orders)} {c.orders === 1 ? "lead" : "leads"}
                {crm && `, ${count(c.qualified)} qualified, ${count(c.won)} won`}
                {also(c.channel) && `. Also helped ${count(also(c.channel)!)} more`}
              </span>
            </span>
            <span className="font-semibold sm:self-start sm:text-right sm:leading-6">
              {c.sales ? (
                money(c.sales, p.currency)
              ) : crm ? (
                <span className="font-normal text-muted-foreground">Nothing yet</span>
              ) : null}
            </span>
          </li>
        ))}
      </ol>
      {!crm && (
        <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-lg bg-secondary/60 px-4 py-3.5">
          <p className="min-w-0 flex-1 basis-72">
            <span className="font-semibold">See which leads close.</span> Connect HubSpot, Salesforce or Pipedrive, and
            each closed sale counts for the ad that started it.
          </p>
          <Button asChild variant="outline" className="bg-card">
            <Link to="../sources" relative="path">
              <Cable /> Connect your CRM
            </Link>
          </Button>
        </div>
      )}
    </>
  );
}
