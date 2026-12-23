import { useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  CircleCheck,
  FileSpreadsheet,
  Megaphone,
  PencilLine,
  Plug,
  TriangleAlert,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/app/shell";
import { Confirm } from "@/components/confirm";
import { CurrencyPicker } from "@/components/currency-picker";
import { DayOrderAsk, type DayOrder } from "@/components/day-order";
import { Logo } from "@/components/logo";
import { Reveal } from "@/components/reveal";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { call, get } from "@/lib/api";
import { ago, plural } from "@/lib/format";
import { money, PLATFORM } from "@/lib/insights";
import { useMoney } from "@/lib/money";
import { useAsked } from "@/lib/asked";
import { cn } from "@/lib/utils";
import { can, Failed, showError, useWorkspace } from "@/lib/workspace";

type Amount = { currency: string; amount: number };
type Platform = {
  platform: string;
  module: string | null;
  accounts: { id: string; name: string; readAt: string | null; error: string | null }[];
  spend: number;
  unrated: Amount[];
  added: string | null;
};
type Costs = {
  currency: string | null;
  platforms: Platform[];
  added: {
    source: string;
    platform: string;
    id: string;
    campaign: string;
    currency: string;
    amount: number;
    from: string;
    to: string;
  }[];
};
type Role = "campaign" | "cost" | "day" | "until" | "id" | "currency" | "clicks" | "impressions";
type Preview = {
  header: string[];
  columns: Partial<Record<Role, string>>;
  needs: ("campaign" | "cost" | "period" | "currency" | "dates")[];
  ask: string | null;
  currency: string | null;
  said: boolean;
  total: Amount[];
  campaigns: { campaign: string; amount: number; clicks: number; currency: string }[];
  campaignCount: number;
  series: { day: string; amount: number }[];
  unrated: string[];
  skipped: { line: number; why: string }[];
  skippedCount: number;
  covered: number;
};

const local = (at: number) => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const day = (d: string) =>
  new Date(`${d}T12:00:00`).toLocaleDateString("en", {
    month: "short",
    day: "numeric",
    ...(d.slice(0, 4) !== local(Date.now()).slice(0, 4) && { year: "numeric" }),
  });
const days = (from: string, to: string) => (from === to ? day(from) : `${day(from)} to ${day(to)}`);
const named = (p: string) => (p === "other" ? "Everything else" : `${PLATFORM[p]} Ads`);

// B272: what each platform's ads cost and how that comes in, connected, by file or written down.
export function AdCostsPage() {
  const { ws, path } = useWorkspace();
  const q = useQuery({
    queryKey: ["ad-costs", path],
    queryFn: () => get<Costs>(`${path}/spend`),
    refetchInterval: 30_000,
  });
  const [params, setParams] = useSearchParams();
  const upload = params.get("upload");
  const [hand, setHand] = useAsked("hand");
  const open = (p: string | null) => setParams(p ? { upload: p } : {}, { replace: true });
  const edit = can(ws, "edit");
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  const a = q.data;
  const most = Math.max(1, ...(a?.platforms.map((p) => p.spend) ?? []));
  const using = (p: Platform) => p.accounts.length > 0 || p.added !== null;
  const mine =
    a?.platforms
      .filter((p) => p.platform !== "other" || using(p))
      .sort((x, y) => Number(using(y)) - Number(using(x)) || y.spend - x.spend) ?? [];
  return (
    <>
      <PageHeader title="Ad costs" lede="What you spend to be seen, so Performance can show what it gives back." />
      {!a ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="grid gap-8">
          <section aria-labelledby="platforms">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <h2 id="platforms" className="text-lg font-semibold">
                The last 30 days
              </h2>
              {mine.some((p) => p.spend > 0) && (
                <Button asChild variant="outline" size="sm">
                  <Link to="../performance" relative="path">
                    See what they gave back <ArrowRight />
                  </Link>
                </Button>
              )}
            </div>
            <ul className="divide-y rounded-xl border bg-card" aria-label="Ad platforms">
              {mine.map((p) => (
                <li
                  key={p.platform}
                  className="grid items-center gap-x-6 gap-y-3 px-5 py-4 md:grid-cols-[14rem_minmax(0,1fr)_auto]"
                >
                  <div className="flex items-center gap-3">
                    <Logo
                      name={p.platform}
                      title={named(p.platform)}
                      icon={p.platform === "other" ? Megaphone : undefined}
                      className={cn(!using(p) && "opacity-55 grayscale")}
                    />
                    <div>
                      <p className={cn("font-semibold", !using(p) && "font-medium text-muted-foreground")}>
                        {named(p.platform)}
                      </p>
                      <How p={p} />
                    </div>
                  </div>
                  {using(p) ? (
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        aria-hidden
                        className="h-3 rounded-r-sm bg-flow transition-[width] duration-500 ease-out"
                        style={{ width: `${Math.max(p.spend ? 0.5 : 0, (p.spend / most) * 70)}%` }}
                      />
                      <span className="whitespace-nowrap">
                        <span className="text-lg font-semibold">{money(p.spend, a.currency)}</span>
                        {p.unrated.length > 0 && (
                          <span className="text-sm text-caution">
                            {" "}
                            and {p.unrated.map((u) => money(u.amount, u.currency)).join(", ")} with no rate
                          </span>
                        )}
                      </span>
                    </div>
                  ) : (
                    <span className="hidden md:block" />
                  )}
                  <div className="flex flex-wrap gap-2 md:justify-end">
                    {p.module && !p.accounts.length && can(ws, "manage") && (
                      <Button asChild size="sm" variant="outline">
                        <Link
                          to={`../sources?add=${p.module}`}
                          relative="path"
                          aria-label={`Connect ${named(p.platform)}`}
                        >
                          <Plug /> Connect
                        </Link>
                      </Button>
                    )}
                    {edit && !p.accounts.length && p.platform !== "other" && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => open(p.platform)}
                        aria-label={`Upload a file from ${named(p.platform)}`}
                      >
                        <Upload /> Upload a file
                      </Button>
                    )}
                    {p.accounts.some((x) => x.error) && (
                      <Button asChild size="sm">
                        <Link to={`../sources/${p.accounts.find((x) => x.error)!.id}`} relative="path">
                          Fix it
                        </Link>
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
          {edit && (
            <section
              aria-label="Costs from anywhere else"
              className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-dashed px-5 py-4"
            >
              <PencilLine className="size-5 shrink-0 text-muted-foreground" aria-hidden />
              <p className="min-w-0 flex-1 basis-72">
                <span className="font-semibold">Paid an influencer, a podcast or for a billboard?</span> Write down what
                it cost, and see what it brought next to your ads.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => setHand(true)}>
                  Write one down
                </Button>
                <Button variant="outline" onClick={() => open("other")}>
                  Upload a list
                </Button>
              </div>
            </section>
          )}
          {a.added.length > 0 && <Added list={a.added} edit={edit} />}
        </div>
      )}
      <Dialog open={!!upload && edit && upload in PLATFORM} onOpenChange={(x) => !x && open(null)}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
          {upload && <FromFile key={upload} platform={upload} close={() => open(null)} />}
        </DialogContent>
      </Dialog>
      <Dialog open={hand} onOpenChange={setHand}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl">
          <ByHand close={() => setHand(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}

// How a platform's costs come in, and whether they are up to date.
function How({ p }: { p: Platform }) {
  const wrong = p.accounts.find((a) => a.error);
  if (wrong) return <p className="text-sm text-fault">The last read failed</p>;
  if (p.accounts.length)
    return (
      <p className="text-sm text-muted-foreground">
        {p.accounts[0]!.readAt ? `Connected, read ${ago(p.accounts[0]!.readAt)}` : "Connected, reading now"}
      </p>
    );
  if (!p.added) return <p className="text-sm text-muted-foreground">Not added</p>;
  const old = p.platform !== "other" && p.added < local(Date.now() - 3 * 86_400_000);
  return (
    <p className={cn("text-sm", old ? "text-caution" : "text-muted-foreground")}>
      {p.added > local(Date.now()) ? "Added" : `Added up to ${day(p.added)}`}
    </p>
  );
}

function Added({ list, edit }: { list: Costs["added"]; edit: boolean }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const remove = async (x: Costs["added"][number]) => {
    try {
      await call("POST", `${path}/spend/remove`, { source: x.source, campaign: x.id });
      toast.success(`Removed ${x.campaign}`);
      void qc.invalidateQueries({ queryKey: ["ad-costs", path] });
    } catch (err) {
      showError(err);
    }
  };
  return (
    <section aria-labelledby="added">
      <h2 id="added" className="mb-3 text-lg font-semibold">
        Costs you added
      </h2>
      <ul className="divide-y rounded-xl border bg-card" aria-label="Costs you added">
        {list.map((x) => (
          <li key={`${x.source} ${x.id} ${x.currency}`} className="flex items-center gap-4 py-3 pr-3 pl-5">
            <p className="min-w-0 flex-1">
              <span className="block truncate font-medium">{x.campaign}</span>
              <span className="block text-sm text-muted-foreground">
                {x.platform === "other" ? "" : `${named(x.platform)}, `}
                {days(x.from, x.to)}
              </span>
            </p>
            <p className="font-medium">{money(x.amount, x.currency)}</p>
            {edit && (
              <Confirm
                title={`Remove what ${x.campaign} cost?`}
                description="Performance stops counting it, for every day it was for."
                action="Remove"
                onConfirm={() => void remove(x)}
              >
                <Button variant="ghost" size="icon" aria-label={`Remove ${x.campaign}`}>
                  <X />
                </Button>
              </Confirm>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

const COLUMNS: { id: Role; label: string }[] = [
  { id: "campaign", label: "Campaign" },
  { id: "cost", label: "Cost" },
  { id: "day", label: "Day" },
  { id: "until", label: "Last day, if a row covers several" },
  { id: "id", label: "Campaign id" },
  { id: "currency", label: "Currency" },
  { id: "clicks", label: "Clicks" },
  { id: "impressions", label: "Times shown" },
];
const NONE = " none";

// A spreadsheet's text. Some ad tools and Excel write it as UTF-16.
async function textOf(f: File) {
  const bytes = new Uint8Array(await f.arrayBuffer());
  const mark =
    bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  return new TextDecoder(mark).decode(bytes);
}

function Period({
  value,
  onChange,
}: {
  value: { from: string; to: string };
  onChange: (p: { from: string; to: string }) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-4">
      <Field>
        <FieldLabel htmlFor="from">First day</FieldLabel>
        <Input
          id="from"
          type="date"
          value={value.from}
          onChange={(e) => onChange({ ...value, from: e.target.value })}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="to">Last day</FieldLabel>
        <Input
          id="to"
          type="date"
          value={value.to}
          min={value.from}
          onChange={(e) => onChange({ ...value, to: e.target.value })}
        />
      </Field>
    </div>
  );
}
const lastMonth = () => ({ from: local(Date.now() - 29 * 86_400_000), to: local(Date.now()) });

function FromFile({ platform, close }: { platform: string; close: () => void }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const [file, setFile] = useState<{ name: string; text: string }>();
  const [over, setOver] = useState(false);
  const [spec, setSpec] = useState<{
    columns?: Preview["columns"];
    currency?: string;
    dates?: DayOrder;
    period?: { from: string; to: string };
  }>({});
  const [p, setPreview] = useState<Preview>();
  // Kept once asked, so the answer can be changed.
  const [asked, setAsked] = useState<{ dates?: string; period?: true }>({});
  const [done, setDone] = useState<{ days: number; campaigns: number }>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);

  // Read again after every answer, so what is shown is what goes in.
  async function look(f: typeof file, next: typeof spec) {
    setSpec(next);
    if (next.period && !(next.period.from && next.period.to && next.period.from <= next.period.to))
      return setProblem("Pick a first day and a last day after it.");
    const turn = ++latest.current;
    setBusy(true);
    setProblem("");
    try {
      const seen = await call<Preview>("POST", `${path}/spend/preview`, {
        csv: f!.text,
        file: f!.name,
        spec: { platform, ...next },
      });
      if (turn !== latest.current) return;
      setPreview(seen);
      setAsked((a) => ({
        ...a,
        ...(seen.ask && { dates: seen.ask }),
        ...(seen.needs.includes("period") && { period: true as const }),
      }));
      // A file with no days most often covers the last month, so that is offered and not left empty.
      if (seen.needs.includes("period") && !next.period) void look(f, { ...next, period: lastMonth() });
    } catch (err) {
      if (turn === latest.current) showError(err);
    } finally {
      if (turn === latest.current) setBusy(false);
    }
  }
  async function choose(f: File | undefined) {
    if (!f) return;
    if (/\.xlsx?$/i.test(f.name)) return setProblem("That's an Excel file. Save it as CSV first, then drop it here.");
    const next = { name: f.name, text: await textOf(f) };
    setFile(next);
    setPreview(undefined);
    setAsked({});
    await look(next, {});
  }
  async function add() {
    setBusy(true);
    try {
      setDone(
        await call("POST", `${path}/spend`, {
          csv: file!.text,
          file: file!.name,
          spec: { platform, ...spec, ...(p!.currency && { currency: spec.currency ?? p!.currency }) },
        }),
      );
      void qc.invalidateQueries({ queryKey: ["ad-costs", path] });
      void qc.invalidateQueries({ queryKey: ["performance"] });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  if (done)
    return (
      <div role="status" className="grid justify-items-center gap-2 py-8 text-center">
        <DialogTitle className="sr-only">Costs added</DialogTitle>
        <CircleCheck className="size-10 animate-pop text-flow" aria-hidden />
        <p className="text-xl font-semibold">
          {plural(done.campaigns, "campaign")} over {plural(done.days, "day")} added
        </p>
        <p className="max-w-[44ch] text-muted-foreground">
          Upload a newer file any time. Days it has again are replaced, never counted twice.
        </p>
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <Button variant="outline" onClick={close}>
            Done
          </Button>
          <Button asChild>
            <Link to="../performance" relative="path">
              See what they gave back <ArrowRight />
            </Link>
          </Button>
        </div>
      </div>
    );

  const unnamed = p && (p.needs.includes("campaign") || p.needs.includes("cost"));
  const empty = p && !unnamed && p.campaignCount === 0;
  const blocked = !p || p.needs.length > 0 || !!empty || !!problem;
  return (
    <div className="grid gap-6">
      <DialogHeader>
        <DialogTitle className="text-xl">
          {platform === "other" ? "Upload a list of costs" : `Upload ${named(platform)} costs`}
        </DialogTitle>
        <DialogDescription>
          {platform === "other"
            ? "A CSV with a campaign or name, a cost and a day on each row."
            : `Export your campaigns from ${named(platform)} as CSV, split by day.`}
        </DialogDescription>
      </DialogHeader>
      <label
        onDragOver={(e) => (e.preventDefault(), setOver(true))}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void choose(e.dataTransfer.files[0]);
        }}
        className={cn(
          "flex cursor-pointer items-center justify-center gap-3 rounded-lg border-2 border-dashed px-4 text-center transition-colors duration-150 hover:bg-accent/50 has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50",
          file ? "py-4" : "flex-col py-10",
          over && "border-flow bg-flow-soft",
        )}
      >
        {file ? (
          <FileSpreadsheet className="size-5 text-flow" aria-hidden />
        ) : (
          <Upload className="size-7 text-muted-foreground" aria-hidden />
        )}
        <span>
          <span className="font-medium">{file ? file.name : "Drop the CSV file here, or choose it"}</span>
          {file && (
            <span className="ml-2 text-sm text-muted-foreground underline underline-offset-4">Choose another</span>
          )}
        </span>
        <input
          type="file"
          accept=".csv,.tsv,.txt,text/csv"
          aria-label="CSV file"
          className="sr-only"
          onChange={(e) => void choose(e.currentTarget.files?.[0])}
        />
      </label>

      {p && !unnamed && !empty && (
        <div
          className={cn(
            "grid animate-in gap-4 transition-opacity duration-200 ease-out fade-in slide-in-from-top-2",
            busy && "opacity-60",
          )}
        >
          <p className="font-display text-2xl leading-tight font-semibold">
            {p.total.map((t) => money(t.amount, t.currency || p.currency)).join(" and ")}{" "}
            <span className="font-normal text-muted-foreground">
              on {plural(p.campaignCount, "campaign")}
              {p.series.length > 0 && `, ${days(p.series[0]!.day, p.series.at(-1)!.day)}`}
            </span>
          </p>
          {p.series.length > 1 && <Bars series={p.series} />}
          <ul aria-label="Campaigns in the file" className="grid gap-1.5 text-sm">
            {p.campaigns.map((x) => (
              <li key={x.campaign} className="flex items-baseline justify-between gap-4">
                <span className="min-w-0 truncate">{x.campaign}</span>
                <span className="shrink-0 text-muted-foreground">
                  {x.clicks > 0 && `${plural(x.clicks, "click")}, `}
                  <span className="text-foreground">{money(x.amount, x.currency || p.currency)}</span>
                </span>
              </li>
            ))}
            {p.campaignCount > p.campaigns.length && (
              <li className="text-muted-foreground">
                and {plural(p.campaignCount - p.campaigns.length, "more", "more")}
              </li>
            )}
          </ul>
        </div>
      )}
      {asked.dates && (
        <DayOrderAsk
          sample={asked.dates}
          value={spec.dates}
          onChange={(dates) => void look(file, { ...spec, dates })}
        />
      )}
      {asked.period && (
        <div className="grid gap-3 rounded-lg bg-caution-soft px-4 py-3.5">
          <p>
            <span className="font-semibold">Which days does it cover?</span>{" "}
            <span className="text-muted-foreground">
              The file has no days, so the cost is shared evenly over them. An export by day tells you more.
            </span>
          </p>
          <Period value={spec.period ?? lastMonth()} onChange={(period) => void look(file, { ...spec, period })} />
        </div>
      )}
      {p && !p.said && !unnamed && !empty && (
        <Field orientation="horizontal" className="justify-between">
          <FieldLabel id="cur">The file names no currency. It&apos;s in</FieldLabel>
          <CurrencyPicker
            short
            label="Currency of the file"
            value={p.currency}
            onChange={(x) => x && void look(file, { ...spec, currency: x })}
          />
        </Field>
      )}
      {p && (p.covered > 0 || p.skippedCount > 0 || p.unrated.length > 0 || empty) && (
        <ul className="grid gap-2 rounded-lg bg-muted/60 px-4 py-3 text-sm">
          {empty && <li>No row here has a campaign and a cost.</li>}
          {p.covered > 0 && (
            <li>
              {named(platform)} is connected and has costs for {plural(p.covered, "of these days", "of these days")}.
              Those keep the account&apos;s own numbers.
            </li>
          )}
          {p.unrated.length > 0 && (
            <li>
              There&apos;s no exchange rate for {p.unrated.join(", ")}, so Performance names these apart until you{" "}
              <Link to="../settings?tab=money" relative="path" className="underline underline-offset-4">
                give one
              </Link>
              .
            </li>
          )}
          {p.skippedCount > 0 && (
            <li>
              {plural(p.skippedCount, "row")} left out.
              <Reveal label="See why">
                <ul className="mt-1.5 grid gap-1" aria-label="Rows left out">
                  {p.skipped.map((s) => (
                    <li key={s.line}>
                      Row {s.line}, {s.why}
                    </li>
                  ))}
                </ul>
              </Reveal>
            </li>
          )}
        </ul>
      )}
      {p && (
        <div>
          {unnamed && (
            <p className="mb-2 flex gap-2.5">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-caution" aria-hidden /> Say which column is the{" "}
              {p.needs.filter((n) => n === "campaign" || n === "cost").join(" and which is the ")}.
            </p>
          )}
          {unnamed ? (
            <Columns p={p} onChange={(columns) => void look(file, { ...spec, columns })} />
          ) : (
            <Reveal label="Which column holds what">
              <Columns p={p} onChange={(columns) => void look(file, { ...spec, columns })} />
            </Reveal>
          )}
        </div>
      )}
      {problem && <FieldError>{problem}</FieldError>}
      {file && (
        <DialogFooter>
          <Button disabled={busy || blocked} onClick={() => void add()}>
            Add these costs
          </Button>
        </DialogFooter>
      )}
    </div>
  );
}

function Columns({ p, onChange }: { p: Preview; onChange: (c: Preview["columns"]) => void }) {
  return (
    <div className="mt-2 divide-y rounded-lg border bg-card">
      {COLUMNS.map((r) => (
        <div key={r.id} className="grid items-center gap-x-4 gap-y-1.5 px-4 py-2 sm:grid-cols-[13rem_minmax(0,1fr)]">
          <span className={cn("text-sm", p.columns[r.id] ? "font-medium" : "text-muted-foreground")}>{r.label}</span>
          <Select
            value={p.columns[r.id] ?? NONE}
            onValueChange={(v) => {
              const { [r.id]: _, ...rest } = p.columns;
              onChange(v === NONE ? rest : { ...rest, [r.id]: v });
            }}
          >
            <SelectTrigger
              size="sm"
              aria-label={`Column with the ${r.label.toLowerCase()}`}
              className="w-60 max-w-full"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE} className="text-muted-foreground">
                Not in this file
              </SelectItem>
              {[...new Set(p.header)].map((h) => (
                <SelectItem key={h} value={h}>
                  {h}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ))}
    </div>
  );
}

// The cost day by day, so a gap or a wrong month is seen before it goes in.
function Bars({ series }: { series: Preview["series"] }) {
  const by = new Map(series.map((s) => [s.day, s.amount]));
  const start = Date.parse(series[0]!.day);
  const n = Math.round((Date.parse(series.at(-1)!.day) - start) / 86_400_000) + 1;
  const all = Array.from({ length: n }, (_, i) => new Date(start + i * 86_400_000).toISOString().slice(0, 10));
  const most = Math.max(...by.values(), 1e-9);
  return (
    <div>
      <div aria-hidden className={cn("flex h-20 items-end border-b", n <= 62 && "gap-0.5")}>
        {all.map((d) => (
          <span
            key={d}
            className="min-w-px flex-1 rounded-t-xs bg-flow transition-[height] duration-300 ease-out"
            style={{ height: `${((by.get(d) ?? 0) / most) * 100}%` }}
          />
        ))}
      </div>
      <p aria-hidden className="mt-1 flex justify-between text-xs text-muted-foreground">
        <span>{day(all[0]!)}</span>
        <span>{day(all.at(-1)!)}</span>
      </p>
    </div>
  );
}

function ByHand({ close }: { close: () => void }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const usual = useMoney().data?.currency ?? "USD";
  const [campaign, setCampaign] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<string>();
  const [period, setPeriod] = useState(() => ({ from: local(Date.now()), to: local(Date.now() + 6 * 86_400_000) }));
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!campaign.trim()) return setProblem("Give it a name.");
    if (!/\d/.test(amount)) return setProblem("Add what it cost.");
    if (!period.from || !period.to || period.from > period.to)
      return setProblem("Pick a first day and a last day after it.");
    setBusy(true);
    try {
      await call("POST", `${path}/spend/one`, {
        platform: "other",
        campaign,
        amount,
        currency: currency ?? usual,
        period,
      });
      toast.success(`Saved what ${campaign.trim()} cost`);
      void qc.invalidateQueries({ queryKey: ["ad-costs", path] });
      void qc.invalidateQueries({ queryKey: ["performance"] });
      close();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void save(e)} className="grid gap-6">
      <DialogHeader>
        <DialogTitle className="text-xl">Write a cost down</DialogTitle>
        <DialogDescription>Shared evenly over the days it was for.</DialogDescription>
      </DialogHeader>
      <Field>
        <FieldLabel htmlFor="name">What was it for?</FieldLabel>
        <Input
          id="name"
          value={campaign}
          onChange={(e) => setCampaign(e.target.value)}
          placeholder="anna-podcast"
          autoComplete="off"
        />
        <FieldDescription>
          Use the campaign name on its{" "}
          <Link to="../links" relative="path">
            link or QR code
          </Link>
          , and the sales it brings show beside it.
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="cost">What did it cost?</FieldLabel>
        <div className="flex gap-2">
          <Input
            id="cost"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
            placeholder="500.00"
          />
          <CurrencyPicker short label="Currency" value={currency ?? usual} onChange={(x) => x && setCurrency(x)} />
        </div>
      </Field>
      <Period value={period} onChange={setPeriod} />
      {problem && <FieldError>{problem}</FieldError>}
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          Save the cost
        </Button>
      </DialogFooter>
    </form>
  );
}
