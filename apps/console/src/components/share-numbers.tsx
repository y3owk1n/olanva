import { ClipboardCheck, FileDown, Printer, Share } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { copy } from "@/lib/copy";
import { count } from "@/lib/format";
import {
  FACTS,
  factName,
  money,
  productName,
  spanOf,
  spendLine,
  whatChanged,
  type Fact,
  type Performance,
} from "@/lib/insights";

type Cell = string | number | null;

// Campaign names come from links anyone can write, and a spreadsheet runs a cell that starts like a formula.
const cell = (v: Cell) => {
  if (v === null) return "";
  if (typeof v === "number") return String(Math.round(v * 100) / 100);
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

function download(name: string, rows: Cell[][]) {
  // The mark at the start tells Excel the file is UTF-8.
  const url = URL.createObjectURL(
    new Blob([`\uFEFF${rows.map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`], { type: "text/csv" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function tables(p: Performance): { name: string; rows: Cell[][] }[] {
  const leads = p.kind === "leads";
  const sales = `${leads ? "Won revenue" : "Sales"}${p.currency ? ` (${p.currency})` : ""}`;
  const head = leads ? ["Leads", "Qualified", "Sales closed", sales] : ["Orders", sales];
  const nums = (x: { orders: number; qualified: number; won: number; sales: number }) =>
    leads ? [x.orders, x.qualified, x.won, x.sales] : [x.orders, x.sales];
  const spend = p.spend;
  const all = [
    {
      name: "Day by day",
      rows: [
        ["Day", "Visitors", ...head, ...(spend ? [`Ad spend (${spend.currency})`] : [])],
        ...p.series.map((d) => [d.day, d.visitors, ...nums(d), ...(spend ? [d.spend] : [])]),
      ],
    },
    {
      name: "Channels",
      rows: [["Channel", "Visitors", ...head], ...p.channels.map((c) => [c.channel, c.visitors, ...nums(c)])],
    },
    {
      name: "Campaigns",
      rows: [
        ["Campaign", "Channel", "Visitors", ...head],
        ...p.campaigns.map((c) => [c.campaign, c.channel, c.visitors, ...nums(c)]),
      ],
    },
    {
      name: "Ad campaigns",
      rows: [
        ["Ad campaign", "Channel", `Spent (${spend?.currency})`, "Clicks", leads ? "Leads" : "Orders", sales],
        ...(spend?.campaigns ?? []).map((c) => [
          c.campaign,
          c.channel,
          c.spend,
          c.clicks,
          c.matched ? c.orders : null,
          c.matched ? c.sales : null,
        ]),
      ],
    },
    {
      name: "Best sellers",
      rows: [["Product", "Sold", sales], ...p.products.map((x) => [productName(x), x.units, x.sales])],
    },
  ];
  return all.filter((t) => t.rows.length > 1);
}

function headlines(p: Performance): string {
  const t = p.totals;
  const leads = p.kind === "leads";
  return [
    spanOf(p).replace(/^./, (c) => c.toUpperCase()),
    ...(p.only
      ? [
          `Only ${Object.entries(p.only)
            .map(([f, v]) => `${FACTS[f as Fact].toLowerCase()} ${factName(f as Fact, v)}`)
            .join(", ")}`,
        ]
      : []),
    whatChanged(p),
    "",
    ...(leads
      ? [`Leads: ${count(t.orders)}`, `Sales closed: ${count(t.won)}`, `Won revenue: ${money(t.sales, p.currency)}`]
      : [
          `Sales: ${money(t.sales, p.currency)}${p.refunds.count ? `, after ${money(p.refunds.amount, p.currency)} refunded` : ""}`,
          `Orders: ${count(t.orders)}`,
          `Visitors: ${count(t.visitors)}`,
        ]),
    ...(p.spend ? ["", spendLine(p.kind, p.spend)] : []),
  ]
    .filter((l) => l !== undefined)
    .join("\n");
}

// B260: the numbers on screen, for a message, a spreadsheet or a deck.
export function ShareNumbers({ p }: { p: Performance }) {
  const slug = (s: string) => s.toLowerCase().replaceAll(" ", "-");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline">
          <Share /> Share
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuItem
          onSelect={() =>
            void copy(headlines(p)).then(
              () => toast.success("Headlines copied. Paste them anywhere."),
              () => toast.error("Your browser didn't allow copying."),
            )
          }
        >
          <ClipboardCheck /> Copy the headlines
        </DropdownMenuItem>
        {/* The menu closes first, so it isn't in the picture. */}
        <DropdownMenuItem onSelect={() => setTimeout(() => window.print(), 250)}>
          <Printer /> Print or save as PDF
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">For a spreadsheet</DropdownMenuLabel>
        {tables(p).map((t) => (
          <DropdownMenuItem key={t.name} onSelect={() => download(`${slug(t.name)}-${p.days}-days.csv`, t.rows)}>
            <FileDown /> {t.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
