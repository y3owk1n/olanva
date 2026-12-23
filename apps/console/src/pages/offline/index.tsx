import { useQuery } from "@tanstack/react-query";
import { ArrowRight, BadgeCheck, FileSpreadsheet, type LucideIcon, PencilLine, Plug } from "lucide-react";
import { Link } from "react-router";
import { PageHeader } from "@/app/shell";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { get } from "@/lib/api";
import { useAsked } from "@/lib/asked";
import { ago, count, plural } from "@/lib/format";
import { money } from "@/lib/insights";
import { cn } from "@/lib/utils";
import { Failed, can, useWorkspace } from "@/lib/workspace";
import { ByHand } from "@/pages/offline/by-hand";
import { FromFile } from "@/pages/offline/from-file";
import { PLACE } from "@/pages/offline/told";

type Offline = {
  days: number;
  sales: number;
  known: number;
  clicked: number;
  currency: string | null;
  value: number;
  unrated: { currency: string; amount: number }[];
  places: { place: string; n: number }[];
  tools: { destination: string; title: string; sent: number; failed: number; waiting: number; held: number }[];
  files: {
    id: string;
    file: string | null;
    event: string | null;
    actor: string;
    imported: number;
    skipped: number;
    createdAt: string;
  }[];
};

// B264: what was sold off the site, from bringing it in to the ad tools that learned of it.
export function OfflinePage() {
  const { ws, path } = useWorkspace();
  const q = useQuery({
    queryKey: ["offline", path],
    queryFn: () => get<Offline>(`${path}/offline`),
    refetchInterval: 15_000,
  });
  const [file, setFile] = useAsked("file");
  const [hand, setHand] = useAsked("hand");
  const way = file ? "file" : hand ? "hand" : undefined;
  const setWay = (w?: "file" | "hand") => (setFile(w === "file"), setHand(w === "hand"));
  const edit = can(ws, "edit");
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  const o = q.data;
  return (
    <>
      <PageHeader
        title="Offline sales"
        lede="Sold by phone, in a store, or signed weeks later. See which ads and visits started them, and let your ad tools learn from them."
      />
      {!o ? (
        <Skeleton className="h-80 rounded-xl" />
      ) : (
        <div className="grid gap-8">
          {o.sales > 0 && <Chain o={o} />}
          {edit && (
            <section aria-labelledby="bring">
              <h2 id="bring" className="mb-3 text-lg font-semibold">
                {o.sales ? "Bring in more" : "Bring them in"}
              </h2>
              <div className="grid gap-3 md:grid-cols-3">
                <Way
                  icon={FileSpreadsheet}
                  title="Upload a spreadsheet"
                  text="From your till, your booking tool or your own list."
                  onClick={() => setWay("file")}
                />
                <Way
                  icon={PencilLine}
                  title="Write one down"
                  text="A single sale, such as one that just came in by phone."
                  onClick={() => setWay("hand")}
                />
                <Way
                  icon={Plug}
                  title="Connect your CRM"
                  text="HubSpot, Salesforce or Pipedrive. Won deals then come in by themselves."
                  to="../sources"
                />
              </div>
            </section>
          )}
          {o.files.length > 0 && (
            <section aria-labelledby="files">
              <h2 id="files" className="mb-3 text-lg font-semibold">
                Brought in before
              </h2>
              <ul className="divide-y rounded-xl border bg-card" aria-label="Brought in before">
                {o.files.map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
                    <FileSpreadsheet className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                    <p className="min-w-0 flex-1 basis-48">
                      <span className="block truncate font-medium">{f.file ?? "A file"}</span>
                      <span className="block text-sm text-muted-foreground">
                        {ago(f.createdAt)}, by {f.actor}
                      </span>
                    </p>
                    <p className="text-sm">
                      {plural(f.imported, f.event === "Order Refunded" ? "refund" : "sale")}
                      {f.skipped > 0 && <span className="text-caution">, {count(f.skipped)} left out</span>}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
      <Dialog open={!!way} onOpenChange={(x) => !x && setWay(undefined)}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
          {way === "file" ? <FromFile close={() => setWay(undefined)} /> : <ByHand close={() => setWay(undefined)} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Way({
  icon: Icon,
  title,
  text,
  onClick,
  to,
}: {
  icon: LucideIcon;
  title: string;
  text: string;
  onClick?: () => void;
  to?: string;
}) {
  const look =
    "group flex h-full w-full flex-col items-start gap-1 rounded-xl border bg-card p-5 text-left transition-[border-color,background-color,scale] duration-150 ease-out outline-none hover:border-primary/40 hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.99]";
  const body = (
    <>
      <Icon className="mb-2 size-6 text-muted-foreground transition-colors group-hover:text-foreground" aria-hidden />
      <span className="font-semibold">{title}</span>
      <span className="text-sm text-muted-foreground">{text}</span>
    </>
  );
  return to ? (
    <Link to={to} relative="path" className={look}>
      {body}
    </Link>
  ) : (
    <button type="button" className={look} onClick={onClick}>
      {body}
    </button>
  );
}

// From the sales brought in to the ad tools told, each step as wide as what is left of them.
function Chain({ o }: { o: Offline }) {
  const steps = [
    {
      n: o.sales,
      title: "Sales brought in",
      text: `${o.value ? `${[money(o.value, o.currency), ...o.unrated.map((x) => money(x.amount, x.currency))].join(" and ")}, ` : ""}${o.places.map((p) => `${count(p.n)} ${PLACE[p.place] ?? `from ${p.place}`}`).join(", ")}`,
    },
    {
      n: o.known,
      title: "Visited your site first",
      text: o.known
        ? "Matched by email, phone or ad click"
        : "None matched yet. An email or a phone in each row makes it possible",
    },
    { n: o.clicked, title: "Clicked an ad first", text: "Within the 90 days before they bought" },
  ];
  return (
    <section aria-labelledby="chain" className="rounded-xl border bg-card p-5 md:p-6">
      <h2 id="chain" className="mb-5 text-xl font-semibold">
        {o.clicked
          ? `Ads had a part in ${count(o.clicked)} of ${plural(o.sales, "offline sale")}`
          : `${plural(o.sales, "offline sale")} in ${o.days} days`}
      </h2>
      <ol aria-label="From sale back to ad" className="grid gap-4">
        {steps.map((s) => (
          <li key={s.title} className="grid items-center gap-x-5 gap-y-1.5 sm:grid-cols-[13rem_minmax(0,1fr)]">
            <span>
              <span className="block font-medium">{s.title}</span>
              <span className="block text-xs text-muted-foreground">{s.text}</span>
            </span>
            <span className="flex items-center gap-3">
              <span
                aria-hidden
                className="h-7 rounded-r-md bg-flow transition-[width] duration-500 ease-out"
                style={{ width: `${Math.max(s.n ? 1 : 0, (s.n / o.sales) * 82)}%` }}
              />
              <span className="text-lg font-semibold tabular-nums">{count(s.n)}</span>
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-6 border-t pt-5">
        {o.tools.length ? (
          <ul aria-label="Ad tools told" className="flex flex-wrap gap-x-8 gap-y-3">
            {o.tools.map((t) => (
              <li key={t.destination} className="flex items-start gap-2.5">
                <BadgeCheck
                  className={cn("mt-0.5 size-5 shrink-0", t.sent ? "text-flow" : "text-muted-foreground")}
                  aria-hidden
                />
                <p>
                  <Link
                    to={`../destinations/${t.destination}`}
                    relative="path"
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {t.title}
                  </Link>{" "}
                  learned of {count(t.sent)}
                  <span className="block text-xs text-muted-foreground">
                    {[
                      t.waiting && `${count(t.waiting)} on the way`,
                      t.held && `${count(t.held)} held back, such as no consent`,
                      t.failed && `${count(t.failed)} not taken`,
                    ]
                      .filter(Boolean)
                      .join(", ") || (t.sent ? "All of them" : "Nothing sent to it yet")}
                  </span>
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="min-w-0 flex-1 basis-72">
              <span className="font-medium">No ad tool hears of these yet.</span>{" "}
              <span className="text-muted-foreground">
                Told about real sales, Google Ads and Meta look for more people like the ones who bought.
              </span>
            </span>
            <Button asChild variant="outline">
              <Link to="../destinations" relative="path">
                Add an ad tool <ArrowRight />
              </Link>
            </Button>
          </p>
        )}
      </div>
    </section>
  );
}
