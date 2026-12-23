import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, CircleCheck, FileSpreadsheet, TriangleAlert, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { CurrencyPicker } from "@/components/currency-picker";
import { type DayOrder, DayOrderAsk } from "@/components/day-order";
import { Reveal } from "@/components/reveal";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { call } from "@/lib/api";
import { plural } from "@/lib/format";
import { money } from "@/lib/insights";
import { cn } from "@/lib/utils";
import { showError, useWorkspace } from "@/lib/workspace";
import { Period } from "@/pages/ad-costs/period";
import { type Amount, Bars, days, lastMonth, named, textOf } from "@/pages/ad-costs/shared";

type Role = "campaign" | "cost" | "day" | "until" | "id" | "currency" | "clicks" | "impressions";

export type Preview = {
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

export function FromFile({ platform, close }: { platform: string; close: () => void }) {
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
