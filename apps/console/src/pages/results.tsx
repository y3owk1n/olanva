import { Link, Navigate } from "react-router";
import { ArrowDown, ArrowUp, Download } from "lucide-react";
import { Bare } from "@/app/bare";
import { CurrencyPicker } from "@/components/currency-picker";
import { SidePicker } from "@/components/kind-picker";
import { Numbers } from "@/components/numbers";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Workspace } from "@/lib/api";
import { count, plural } from "@/lib/format";
import { spanOf, money, percent, useRange, type Performance, type Side } from "@/lib/insights";
import { busy, isNew, leftOut, sells, together, useBrands, type Brand } from "@/lib/results";
import { cn } from "@/lib/utils";
import { useMe, useWorkspaces } from "@/lib/workspace";
import { RangePicker } from "@/components/range-picker";

// The currency most of them report in, until someone picks another.
function usual(list: Workspace[]): string {
  const n = new Map<string, number>();
  for (const w of list) if (w.currency) n.set(w.currency, (n.get(w.currency) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? "USD";
}
const main = (p: Performance) => (p.kind === "leads" ? p.totals.orders : p.totals.sales);
const before = (p: Performance) => (p.previous ? (p.kind === "leads" ? p.previous.orders : p.previous.sales) : null);
const names = (xs: string[]) =>
  new Intl.ListFormat("en", { type: "conjunction" }).format(
    xs.length > 3 ? [...xs.slice(0, 3), `${xs.length - 3} more`] : xs,
  );

// B311: every brand someone has, side by side and added up in one currency.
export function Results() {
  const me = useMe();
  const all = useWorkspaces();
  const range = useRange();
  const params = new URLSearchParams(location.search);
  const spaces = all.data ?? [];
  const sides = (["shop", "leads"] as Side[]).filter((s) => spaces.some((w) => sells(w, s)));
  const side = sides.includes(range.view) ? range.view : (sides[0] ?? "shop");
  const groups = [
    ...new Map(spaces.flatMap((w) => (w.groupId ? [[w.groupId, w.group!] as const] : []))).entries(),
  ].sort((a, b) => a[1].localeCompare(b[1]));
  const group = groups.some(([id]) => id === params.get("group")) ? params.get("group") : null;
  const list = spaces.filter((w) => sells(w, side) && (!group || w.groupId === group));
  const currency = params.get("currency") ?? (all.data ? usual(list) : null);
  const settled = params.get("new") === "out";
  const brands = useBrands(list, side, range.days, currency);
  if (!me.data || !all.data) return null;
  if (all.data.length < 2) return <Navigate to="/" replace />;

  const failed = brands.filter((b) => b.error && !b.p);
  const waiting = brands.some((b) => !b.p && !b.error);
  const fresh = brands.filter((b) => b.p && isNew(b.p));
  const counted = brands
    .filter((b) => b.p && !(settled && isNew(b.p)))
    .sort((a, b) => main(b.p!) - main(a.p!) || a.w.name.localeCompare(b.w.name));
  const sum = !waiting && counted.length ? together(counted.map((b) => b.p!)) : undefined;
  const lost = counted.filter((b) => leftOut(b.p!).length);
  return (
    <Bare
      email={me.data.email}
      title="Results"
      lede={sum ? said(sum, counted) : "How each brand is doing, side by side."}
    >
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <SidePicker views={sides} side={side} onChange={(v) => range.set({ side: v === "leads" ? v : null })} />
        <RangePicker days={range.days} onChange={(d) => range.set({ days: d })} />
        {groups.length > 0 && (
          <Select value={group ?? "all"} onValueChange={(v) => range.set({ group: v === "all" ? null : v })}>
            <SelectTrigger aria-label="Group" className="bg-card">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Every group</SelectItem>
              {groups.map(([id, name]) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <CurrencyPicker label="Currency" short value={currency} onChange={(c) => range.set({ currency: c })} />
        {sum && (
          <Button variant="outline" className="ml-auto" onClick={() => save(counted, sum, range.days)}>
            <Download /> Download
          </Button>
        )}
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
        {failed.length > 0 && (
          <p role="alert" className="rounded-xl border bg-fault-soft px-5 py-3 text-sm">
            {names(failed.map((b) => b.w.name))} couldn&apos;t be read just now, and{" "}
            {failed.length === 1 ? "is" : "are"} in none of this.
          </p>
        )}
        {sum ? (
          <Numbers p={sum} />
        ) : waiting ? (
          <Skeleton className="h-96 rounded-xl" />
        ) : (
          <p className="rounded-xl border border-dashed px-5 py-8 text-center text-muted-foreground">
            No numbers here yet.
          </p>
        )}
        {fresh.length > 0 &&
          !waiting &&
          fresh.length < brands.filter((b) => b.p && busy(b.p)).length + (settled ? 1 : 0) && (
            <p className="-mt-3 text-sm text-muted-foreground">
              {settled
                ? `Without ${names(fresh.map((b) => b.w.name))}, which wasn't measured the time before.`
                : `${names(fresh.map((b) => b.w.name))} ${fresh.length === 1 ? "wasn't" : "weren't"} measured the time before, so the whole isn't compared.`}{" "}
              <button
                type="button"
                className="font-medium text-foreground underline underline-offset-4"
                onClick={() => range.set({ new: settled ? null : "out" })}
              >
                {settled ? "Put them back" : "Compare without them"}
              </button>
            </p>
          )}
        <Brands
          brands={settled ? brands.filter((b) => !b.p || !isNew(b.p)) : brands}
          side={side}
          days={range.days}
          currency={currency}
        />
        {lost.length > 0 && (
          <p className="text-sm text-muted-foreground">
            Left out, as no exchange rate is known:{" "}
            {names(lost.flatMap((b) => leftOut(b.p!).map((x) => `${money(x.amount, x.currency)} at ${b.w.name}`)))}. An
            owner can set a rate under Settings, Money.
          </p>
        )}
      </div>
    </Bare>
  );
}

function said(p: Performance, counted: Brand[]): string {
  const [now, was, top] = [main(p), before(p), counted[0]];
  const what = p.kind === "leads" ? "Leads" : "Sales";
  const most =
    counted.length > 1 && top && main(top.p!) > 0 ? ` ${top.w.name} brought ${percent(main(top.p!) / now)}.` : "";
  if (!was) return `${plural(counted.length, "brand")} in ${spanOf(p)}.${most}`;
  const move = now / was - 1;
  return `${what} across ${plural(counted.length, "brand")} are ${Math.abs(move) < 0.005 ? "the same as" : `${move > 0 ? "up" : "down"} ${percent(Math.abs(move))} on`} the ${p.days} days before.${most}`;
}

function Brands({
  brands,
  side,
  days,
  currency,
}: {
  brands: Brand[];
  side: Side;
  days: string;
  currency: string | null;
}) {
  const leads = side === "leads";
  const spends = brands.some((b) => b.p?.spend);
  const top = Math.max(1, ...brands.map((b) => (b.p ? main(b.p) : 0)));
  const rows = [...brands].sort(
    (a, b) => (b.p ? main(b.p) : -1) - (a.p ? main(a.p) : -1) || a.w.name.localeCompare(b.w.name),
  );
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <Table aria-label="Brands">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-5">Brand</TableHead>
            <TableHead className="w-[34%]">{leads ? "Leads" : "Sales"}</TableHead>
            <TableHead>Change</TableHead>
            <TableHead className="text-right">{leads ? "Won revenue" : "Orders"}</TableHead>
            {spends && (
              <>
                <TableHead className="text-right">Ad spend</TableHead>
                <TableHead className="text-right">
                  Back for every {currency && money(1, currency).replace(/[.,]0+$/, "")}
                </TableHead>
              </>
            )}
            <TableHead className="w-0 p-0 pr-2">
              <span className="sr-only">Open</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ w, p, error }) => (
            <TableRow key={w.id}>
              <TableCell className="pl-5">
                <Link
                  to={`/w/${w.id}/performance?${new URLSearchParams({ days, ...(leads && { side }) })}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {w.name}
                </Link>
                {w.group && <span className="block text-sm text-muted-foreground">{w.group}</span>}
              </TableCell>
              {!p ? (
                <TableCell colSpan={6} className="pr-5 text-muted-foreground">
                  {error ? "Couldn't be read just now" : <Skeleton className="h-5 w-full" />}
                </TableCell>
              ) : (
                <>
                  <TableCell>
                    <span className="flex items-center gap-3">
                      <span className="w-28 shrink-0 font-semibold tabular-nums">
                        {leads ? count(main(p)) : money(main(p), p.currency)}
                      </span>
                      <span aria-hidden className="h-2 min-w-10 flex-1 overflow-hidden rounded-full bg-secondary">
                        <span
                          className="block h-full rounded-full bg-flow"
                          style={{ width: `${Math.max(0, (main(p) / top) * 100)}%` }}
                        />
                      </span>
                    </span>
                  </TableCell>
                  <TableCell>
                    <Move now={main(p)} was={before(p)} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {leads ? money(p.totals.sales, p.currency) : count(p.totals.orders)}
                  </TableCell>
                  {spends && (
                    <>
                      <TableCell className="text-right tabular-nums">
                        {p.spend ? (
                          money(p.spend.total, p.currency)
                        ) : (
                          <span className="text-muted-foreground">None</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right font-medium tabular-nums">
                        {p.spend && p.spend.total > 0 ? money(p.spend.sales / p.spend.total, p.currency) : ""}
                      </TableCell>
                    </>
                  )}
                  <TableCell className="w-0 p-0 pr-2" />
                </>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function Move({ now, was }: { now: number; was: number | null }) {
  if (was === null) return <span className="text-sm text-muted-foreground">New</span>;
  if (!was) return <span className="text-sm text-muted-foreground">{now ? "None before" : ""}</span>;
  const by = now / was - 1;
  if (Math.abs(by) < 0.005) return <span className="text-sm text-muted-foreground">The same</span>;
  const Icon = by > 0 ? ArrowUp : ArrowDown;
  return (
    <span className="flex items-center gap-1 text-sm whitespace-nowrap">
      <Icon className={cn("size-3.5", by > 0 ? "text-flow" : "text-fault")} aria-hidden /> {percent(Math.abs(by))}{" "}
      {by > 0 ? "up" : "down"}
    </span>
  );
}

// The table as a spreadsheet, for whoever wants it in their own report.
function save(counted: Brand[], sum: Performance, days: string) {
  const leads = sum.kind === "leads";
  // A name a spreadsheet would run as a formula stays text.
  const cell = (v: string | number | null) =>
    typeof v === "number"
      ? String(Math.round(v * 100) / 100)
      : v === null
        ? ""
        : `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replaceAll('"', '""')}"`;
  const row = (name: string, group: string | null, p: Performance) => [
    name,
    group,
    ...(leads
      ? [p.totals.orders, p.previous?.orders ?? null, p.totals.qualified, p.totals.won]
      : [p.totals.orders, p.previous?.orders ?? null]),
    p.totals.sales,
    p.previous?.sales ?? null,
    p.totals.spend,
    p.currency,
  ];
  const head = [
    "Brand",
    "Group",
    ...(leads ? ["Leads", "Leads before", "Qualified", "Sales closed"] : ["Orders", "Orders before"]),
    leads ? "Won revenue" : "Sales",
    leads ? "Won revenue before" : "Sales before",
    "Ad spend",
    "Currency",
  ];
  const lines = [head, ...counted.map((b) => row(b.w.name, b.w.group, b.p!)), row("Together", null, sum)].map((r) =>
    r.map(cell).join(","),
  );
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([`${lines.join("\r\n")}\r\n`], { type: "text/csv" }));
  a.download = `results-${days}-days-to-${sum.series.at(-1)?.day ?? "today"}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}
