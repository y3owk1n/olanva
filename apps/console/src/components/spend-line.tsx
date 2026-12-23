import type { ReactNode } from "react";
import { adPlatforms } from "@olanva/platforms";
import { CopyButton } from "@/components/copy-button";
import { count, plural } from "@/lib/format";
import { money, type Performance } from "@/lib/insights";
import { cn } from "@/lib/utils";

// The tag that lets a sale name the ad that brought it, for each platform's own link settings.
export const TAGS = adPlatforms.map((p) => ({
  platform: p.id,
  name: p.ads,
  where: p.tag.where,
  // One that has none writes its own.
  tag:
    p.tag.campaign &&
    `utm_source=${p.link.source}&utm_medium=${p.link.medium}&utm_campaign=${p.tag.campaign}${p.each ? `&utm_content=${p.each.ad}` : ""}`,
}));

export function LinkTag({ t }: { t: (typeof TAGS)[number] }) {
  return (
    <>
      <p>
        <span className="font-medium">{t.name}.</span> {t.where}.
      </p>
      {t.tag && (
        <div className="mt-1.5 flex items-center gap-2 rounded-md border bg-card py-1 pr-1 pl-3">
          <code className="min-w-0 flex-1 truncate text-xs">{t.tag}</code>
          <CopyButton value={t.tag} label={`Copy the ${t.name} tag`} />
        </div>
      )}
    </>
  );
}

type Cost = {
  spend: number;
  sales: number;
  orders: number;
  won: number;
  // Whether its sales can be told. made and fresh are left out where they aren't known.
  matched: boolean;
  made?: number | null;
  fresh?: number;
  // Many sales don't say which it was, so its own are a least and no verdict.
  least?: boolean;
};

// What something cost over what it brought, and what that comes to: a campaign, or an ad in it.
export function SpendLine({
  name,
  note,
  r,
  p,
  top,
}: {
  name: string;
  note: ReactNode;
  r: Cost;
  p: Performance;
  top: number;
}) {
  const currency = p.spend!.currency;
  const thing = p.kind === "leads" ? "lead" : "order";
  const back = r.sales > 0 && r.spend > 0 ? r.sales / r.spend : null;
  // What is left of it, else what the business keeps of each sale, else all of it.
  const kept = r.made ?? (r.sales * (p.profit.margin ?? 100)) / 100;
  return (
    <div className="grid items-start gap-x-6 gap-y-2 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_8.5rem]">
      <span className="min-w-0">
        <span className="block truncate font-medium" title={name}>
          {name}
        </span>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">{note}</span>
      </span>
      <span className="grid gap-1 pt-1.5">
        <Bar size={r.spend / top} tone="bg-muted-foreground/35" label={money(r.spend, currency)} />
        <Bar
          size={r.sales / top}
          tone="bg-flow"
          label={r.sales ? money(r.sales, currency) : r.matched ? "Nothing yet" : "Not known"}
        />
      </span>
      <span className="sm:text-right">
        {back !== null ? (
          <>
            <span
              className={cn("block text-lg leading-tight font-semibold", kept < r.spend && !r.least && "text-fault")}
            >
              {back.toFixed(1)}x
            </span>
            <span className="block text-xs text-muted-foreground">
              {r.least ? "at least" : "back"},{" "}
              {plural(p.kind === "leads" ? r.won : r.orders, p.kind === "leads" ? "sale" : "order")}
            </span>
            {r.made != null && (
              <span className={cn("block text-xs font-medium", r.made < r.spend ? "text-fault" : "text-flow")}>
                {r.made < r.spend ? "Lost" : "Kept"} {money(Math.abs(r.made - r.spend), currency)}
              </span>
            )}
            {p.kind === "shop" && r.orders > 0 && r.fresh !== undefined && (
              <span className="block text-xs text-muted-foreground">
                {r.fresh ? `${count(r.fresh)} new, ${money(r.spend / r.fresh, currency)} each` : "Nobody new"}
              </span>
            )}
          </>
        ) : r.orders > 0 ? (
          <>
            <span className="block text-lg leading-tight font-semibold">{money(r.spend / r.orders, currency)}</span>
            <span className="block text-xs text-muted-foreground">
              a {thing}, {count(r.orders)} in all
            </span>
          </>
        ) : (
          <span className="block pt-0.5 text-sm text-muted-foreground">
            {r.matched ? `No ${thing} yet` : "Can't tell"}
          </span>
        )}
      </span>
    </div>
  );
}

function Bar({ size, tone, label }: { size: number; tone: string; label: string }) {
  return (
    <span className="flex items-center gap-2.5">
      <span
        aria-hidden
        className={cn("h-3 shrink-0 rounded-r-sm transition-[width] duration-500 ease-out", tone)}
        style={{ width: `${Math.max(size ? 0.5 : 0, size * 78)}%` }}
      />
      <span className="text-xs whitespace-nowrap">{label}</span>
    </span>
  );
}
