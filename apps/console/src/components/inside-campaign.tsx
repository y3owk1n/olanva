import { useState } from "react";
import { ChevronRight } from "lucide-react";
import type { EachAds } from "@olanva/api-types";
import { adPlatform } from "@olanva/platforms";
import { LinkTag, SpendLine, TAGS } from "@/components/spend-line";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { plural } from "@/lib/format";
import { money, useEachAd, type Model, type Performance, type Spend } from "@/lib/insights";
import { FailedPart } from "@/lib/workspace";
import { lost } from "@/lib/missing";

// The days and the credit the page is showing.
export type Asked = { days: string; model: Model };
type Campaign = Spend["campaigns"][number];
type Line = EachAds["ads"][number];
const FEW = 6;

// B382: a campaign opened to its ads, as they are what a marketer turns on and off.
export function InsideCampaign({ r, p, asked }: { r: Campaign; p: Performance; asked: Asked }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="print:hidden">
      <CollapsibleTrigger
        aria-label={`${open ? "Hide its ads" : "See its ads"}, ${r.campaign}`}
        className="group/ads inline-flex items-center gap-1 rounded-sm text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <ChevronRight className="size-3.5 transition-transform group-data-[state=open]/ads:rotate-90" />
        {open ? "Hide its ads" : "See its ads"}
      </CollapsibleTrigger>
      <CollapsibleContent>{open && <Ads r={r} p={p} asked={asked} />}</CollapsibleContent>
    </Collapsible>
  );
}

function Ads({ r, p, asked }: { r: Campaign; p: Performance; asked: Asked }) {
  const q = useEachAd(r, asked.days, asked.model, p.kind);
  const [by, setBy] = useState<"ad" | "group">("ad");
  const [all, setAll] = useState(false);
  if (lost(q))
    return (
      <p className="mt-3">
        <FailedPart error={q.error}>Its ads couldn&apos;t be counted just now.</FailedPart>
      </p>
    );
  if (!q.data) return <Skeleton className="mt-3 h-32 rounded-lg" />;
  const { ads, rest, untold } = q.data;
  const group = adPlatform(r.platform)?.each?.group ?? "group";
  const groups = new Set(ads.map((x) => x.groupId)).size;
  const rows = by === "ad" ? ads : together(ads);
  const top = Math.max(...rows.flatMap((x) => [x.spend, x.sales]), 1);
  const missed = untold.orders + untold.won;
  // Past one in ten, what an ad brought is only the least it did.
  const least = missed > (r.orders + r.won) / 10;
  const tag = TAGS.find((t) => t.platform === r.platform);
  return (
    <div className="mt-3 rounded-lg bg-muted/50 p-4">
      {groups > 1 && (
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={by}
          onValueChange={(v) => v && (setBy(v as typeof by), setAll(false))}
          aria-label="Show by"
          className="mb-4 bg-card"
        >
          <ToggleGroupItem value="ad">Ads</ToggleGroupItem>
          <ToggleGroupItem value="group">{group[0]!.toUpperCase() + group.slice(1)}s</ToggleGroupItem>
        </ToggleGroup>
      )}
      <ol aria-label={`${r.campaign}, by ${by === "ad" ? "ad" : group}`} className="grid gap-4">
        {rows.slice(0, all ? undefined : FEW).map((x) => (
          <li key={`${x.groupId} ${x.id}`}>
            <SpendLine
              name={by === "ad" ? x.ad : x.group}
              note={
                <span className="truncate">
                  {[by === "ad" && groups > 1 && x.group, plural(x.clicks, "click")].filter(Boolean).join(", ")}
                </span>
              }
              r={{ ...x, matched: r.matched && !least, least }}
              p={p}
              top={top}
            />
          </li>
        ))}
      </ol>
      {rows.length > FEW && !all && (
        <Button variant="ghost" size="sm" className="mt-3" onClick={() => setAll(true)}>
          Show all {rows.length}
        </Button>
      )}
      {rest > 0 && (
        <p className="mt-4 text-sm text-muted-foreground">
          {money(rest, q.data.currency)} more went on this campaign than its ads account for.
        </p>
      )}
      {missed > 0 && (
        <div className="mt-4 text-sm">
          <p>
            <span className="font-medium">
              {p.kind === "leads" ? plural(untold.orders, "lead") : plural(untold.orders, "order")}
              {untold.sales > 0 && `, ${money(untold.sales, q.data.currency)},`}
            </span>{" "}
            came from this campaign by a link that doesn&apos;t say which ad. This tag does, from the next click on.{" "}
            {adPlatform(r.platform)?.each?.careful}
          </p>
          {tag && (
            <div className="mt-3">
              <LinkTag t={tag} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// The same added up by what the platform keeps ads in.
function together(ads: Line[]): Line[] {
  const out = new Map<string, Line>();
  for (const x of ads) {
    const g = out.get(x.groupId);
    if (!g) out.set(x.groupId, { ...x, id: "" });
    else for (const k of ["spend", "clicks", "orders", "won", "sales"] as const) g[k] += x[k];
  }
  return [...out.values()].sort((a, b) => b.spend - a.spend);
}
