import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { count } from "@/lib/format";
import {
  factName,
  money,
  percent,
  share,
  useBreakdown,
  type By,
  type Fact,
  type Model,
  type Only,
  type Side,
} from "@/lib/insights";
import { Times } from "@/components/times";
import { cn } from "@/lib/utils";

const TABS: Record<By, { label: string; column: string; says: string }> = {
  site: {
    label: "Your sites",
    column: "Site",
    says: "Which of your sites a visit began on, and what those visits brought.",
  },
  page: {
    label: "Landing pages",
    column: "Began on",
    says: "The page a visit began on, and what those visits brought.",
  },
  country: { label: "Countries", column: "Country", says: "Where people were, as near as a country." },
  device: {
    label: "Devices",
    column: "Device",
    says: "What they came on. Someone can look on a phone and buy on a computer.",
  },
  content: { label: "Ads", column: "Ad", says: "Which ad or link in a campaign, by utm_content." },
  term: { label: "Search words", column: "Words", says: "What the ad was shown for, by utm_term." },
  host: { label: "Linked from", column: "Site", says: "Other sites that link to you." },
  exit: { label: "Last pages", column: "Left from", says: "The last page people saw before they left." },
};
const FEW = 8;

// B320: the same visitors and sales, by one thing about the visit. A row narrows the whole page to it.
export function Closer({
  sites,
  days,
  model,
  view,
  only,
  narrow,
}: {
  sites: number;
  days: string;
  model: Model;
  view: Side;
  only: Only;
  narrow: (f: Fact, v: string, along?: Only) => void;
}) {
  const [tab, setTab] = useState<By | "time">("page");
  const by = tab === "time" ? "page" : tab;
  const [all, setAll] = useState(false);
  const q = useBreakdown(by, days, model, view, only);
  const rows = q.data?.rows ?? [];
  const t = TABS[by];
  const leads = view === "leads";
  const sold = by !== "exit";
  const top = Math.max(1, ...rows.map((r) => (sold ? r.sales || r.orders : r.visitors)));
  // Only blanks: the links or the site don't say it.
  const silent = q.data && rows.every((r) => !r.name);
  return (
    <section aria-labelledby="closer" className="rounded-xl border bg-card">
      <div className="px-5 pt-5 md:px-6 md:pt-6">
        <h2 id="closer" className="text-xl font-semibold">
          Look closer
        </h2>
        <div className="-mx-1 mt-3 overflow-x-auto px-1 pb-1">
          <Tabs value={tab} onValueChange={(v) => (setTab(v as typeof tab), setAll(false))}>
            <TabsList aria-label="Look at them by">
              {(Object.keys(TABS) as By[])
                .filter((k) => k !== "site" || sites > 1)
                .map((k) => (
                  <TabsTrigger key={k} value={k}>
                    {TABS[k].label}
                  </TabsTrigger>
                ))}
              <TabsTrigger value="time">Times</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <p className="mt-2 text-sm text-muted-foreground">
          {tab === "time" ? "The days and hours people come and buy, to pick when your ads run." : t.says}
        </p>
      </div>
      {tab === "time" ? (
        <Times days={days} model={model} view={view} only={only} />
      ) : !q.data ? (
        <div className="p-5 md:p-6">
          {q.error ? (
            <p className="text-sm text-fault">This couldn&apos;t be counted just now.</p>
          ) : (
            <Skeleton className="h-48 rounded-lg" />
          )}
        </div>
      ) : silent ? (
        <p className="px-5 pt-4 pb-6 text-muted-foreground md:px-6">
          {by === "content" || by === "term"
            ? `No link said so in this time. Add ${by === "content" ? "utm_content" : "utm_term"} to your ads' links, and each shows up here with what it sold.`
            : "Nothing says so in this time."}
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto pb-2">
          <Table aria-label={t.label}>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5 md:pl-6">{t.column}</TableHead>
                <TableHead className="text-right">Visitors</TableHead>
                <TableHead className="text-right">Left at once</TableHead>
                {sold && (
                  <>
                    <TableHead className="text-right">{leads ? "Leads" : "Orders"}</TableHead>
                    <TableHead className="pr-5 text-right md:pr-6">{leads ? "Won revenue" : "Sales"}</TableHead>
                  </>
                )}
                {!sold && <TableHead className="w-0 p-0 pr-5" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.slice(0, all ? undefined : FEW).map((r) => {
                const name = r.title ?? factName(by, r.name);
                return (
                  <TableRow key={`${r.name} ${r.note}`}>
                    <TableCell className="max-w-[22rem] pl-5 md:pl-6">
                      {by === "exit" ? (
                        <span className="block truncate font-medium">{name}</span>
                      ) : (
                        <button
                          type="button"
                          title={`Only ${name}`}
                          onClick={() =>
                            narrow(
                              by,
                              r.name ?? "",
                              r.note ? (by === "page" ? { site: r.note } : { campaign: r.note }) : {},
                            )
                          }
                          className={cn(
                            "block max-w-full truncate rounded-sm text-left font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50",
                            !r.name && "text-muted-foreground",
                          )}
                        >
                          {name}
                        </button>
                      )}
                      {r.note && <span className="block truncate text-xs text-muted-foreground">{r.note}</span>}
                      <span
                        aria-hidden
                        className="mt-1.5 block h-1 rounded-full bg-flow"
                        style={{ width: `${Math.max(1, ((sold ? r.sales || r.orders : r.visitors) / top) * 100)}%` }}
                      />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{count(r.visitors)}</TableCell>
                    <TableCell className="text-right text-muted-foreground tabular-nums">
                      {percent(share(r.quick, r.visits))}
                    </TableCell>
                    {sold && (
                      <>
                        <TableCell className="text-right tabular-nums">
                          {count(r.orders)}
                          {r.visitors > 0 && r.orders > 0 && r.orders <= r.visitors && (
                            <span className="ml-1.5 text-xs text-muted-foreground">
                              {percent(share(r.orders, r.visitors))}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="pr-5 text-right font-medium tabular-nums md:pr-6">
                          {money(r.sales, q.data.currency)}
                        </TableCell>
                      </>
                    )}
                    {!sold && <TableCell className="w-0 p-0 pr-5" />}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {rows.length > FEW && !all && (
            <Button variant="ghost" size="sm" className="mt-1 ml-3 md:ml-4" onClick={() => setAll(true)}>
              Show all {rows.length}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
