import { keptClicks } from "@olanva/platforms";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, CircleCheck, Download, FileSpreadsheet, TriangleAlert, Upload } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { CurrencyPicker } from "@/components/currency-picker";
import { type DayOrder, DayOrderAsk } from "@/components/day-order";
import { EventPicker } from "@/components/event-picker";
import { Reveal } from "@/components/reveal";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { call } from "@/lib/api";
import { count, plural } from "@/lib/format";
import { money } from "@/lib/insights";
import { cn } from "@/lib/utils";
import { showError, useWorkspace } from "@/lib/workspace";
import {
  type Done,
  Found,
  Permission,
  type Place,
  type Preview,
  Where,
  type Yes,
  basisOf,
  day,
  usePurposes,
  useUsual,
} from "@/pages/offline/told";

// What a sale needs, each filled by one column. Asked this way round, a file's other columns can
// be left alone.
const ROLES = [
  { id: "email", label: "Email", target: "email", like: /e-?mail/i },
  { id: "phone", label: "Phone", target: "phone", like: /phone|mobile|\btel\b/i },
  {
    id: "click",
    label: "Ad click id",
    target: "click",
    like: new RegExp(`${keptClicks.map((k) => k.id).join("|")}|click.?id`, "i"),
  },
  { id: "when", label: "Date", target: "timestamp", like: /date|when|time|closed|sold/i },
  { id: "amount", label: "Amount", target: "amount", like: /amount|total|value|price|revenue|sum/i },
  { id: "currency", label: "Currency", target: "currency", like: /currency/i },
  { id: "order", label: "Order or receipt number", target: "id", like: /order|receipt|invoice|deal|ref|^id$|number/i },
] as const;

type Role = (typeof ROLES)[number]["id"];

const NONE = " none";

// The first line's columns, quotes and all. The server reads the rest.
function columnsOf(text: string): string[] {
  const line = text.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] ?? "";
  return [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)]
    .map((m) => (m[1]?.replaceAll('""', '"') ?? m[2] ?? "").trim())
    .filter(Boolean);
}

function template() {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob(
      [
        "Order number,Email,Phone,Date,Amount,Currency,Google click id (gclid)\r\n1001,ann@example.com,+1 415 555 0123,2026-12-01,120.00,USD,\r\n",
      ],
      { type: "text/csv" },
    ),
  );
  a.download = "offline-sales.csv";
  a.click();
  URL.revokeObjectURL(a.href);
}

export function FromFile({ close }: { close: () => void }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const usual = useUsual();
  const purposes = usePurposes();
  const [file, setFile] = useState<{ name: string; text: string; columns: string[] }>();
  const [over, setOver] = useState(false);
  const [place, setPlace] = useState<Place>();
  const [event, setEvent] = useState(usual.event);
  const [roles, setRoles] = useState<Partial<Record<Role, string>>>({});
  const [click, setClick] = useState("gclid");
  const [currency, setCurrency] = useState<string>();
  const [yes, setYes] = useState<Yes>();
  const [yesColumn, setYesColumn] = useState<string>();
  const [preview, setPreview] = useState<Preview>();
  const [dates, setDates] = useState<DayOrder>();
  const [asked, setAsked] = useState("");
  const [done, setDone] = useState<Done>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const back = event === "Order Refunded";

  async function choose(f: File | undefined) {
    if (!f) return;
    const text = await f.text();
    const columns = columnsOf(text);
    if (columns.length < 2)
      return setProblem("That doesn't look like a CSV file. In Excel or Google Sheets, save it as CSV first.");
    const taken = new Set<string>();
    const guess: Partial<Record<Role, string>> = {};
    for (const r of ROLES) {
      const c = columns.find((x) => !taken.has(x) && r.like.test(x));
      if (c) taken.add((guess[r.id] = c));
    }
    setClick(keptClicks.find((k) => guess.click?.toLowerCase().includes(k.id))?.id ?? "gclid");
    setFile({ name: f.name, text, columns });
    setRoles(guess);
    setDates(undefined);
    setAsked("");
    setProblem("");
  }
  const spec = (order = dates) => ({
    type: "track",
    event,
    offline: place,
    ...(order && { dates: order }),
    ...(!roles.currency && { currency: currency ?? usual.currency }),
    columns: {
      ...Object.fromEntries(
        ROLES.flatMap((r) =>
          roles[r.id]
            ? [
                [
                  roles[r.id]!,
                  r.id === "click" ? `click.${click}` : r.id === "order" && back ? "property.order_id" : r.target,
                ],
              ]
            : [],
        ),
      ),
      ...(yes === "column" && yesColumn && { [yesColumn]: `consent.${purposes[0]}` }),
    },
    ...basisOf(yes!, purposes),
  });
  async function run<T>(route: string, extra: object, then: (r: T) => void, order = dates) {
    setBusy(true);
    try {
      then(
        await call<T>("POST", `${path}${route}`, { csv: file!.text, file: file!.name, spec: spec(order), ...extra }),
      );
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  function check() {
    if (!place) return setProblem("Say where these sales happened.");
    if (back && !roles.order)
      return setProblem("Pick the column with the order number, so each refund comes off the right sale.");
    if (!back && !roles.email && !roles.phone && !roles.click)
      return setProblem("Pick a column with an email, a phone or an ad click id, so each sale can be tied to someone.");
    if (!yes || (yes === "column" && !yesColumn))
      return setProblem("Say whether your ad tools may learn of these people.");
    setProblem("");
    look();
  }
  function look(order = dates) {
    setDates(order);
    void run<Preview>("/imports/preview", {}, (p) => (setPreview(p), p.ask && setAsked(p.ask)), order);
  }

  if (done)
    return (
      <div role="status" className="grid justify-items-center gap-2 py-8 text-center">
        <DialogTitle className="sr-only">Brought in</DialogTitle>
        <CircleCheck className="size-10 animate-pop text-flow" aria-hidden />
        <p className="text-xl font-semibold">{plural(done.imported, back ? "refund" : "sale")} brought in</p>
        <p className="max-w-[44ch] text-muted-foreground">
          {back
            ? "They come off your sales on the day the money went back"
            : "They show in Performance on the day they happened"}
          {yes === "own" ? "." : ", and your ad tools hear of them within a minute."}
        </p>
        <Button className="mt-3" onClick={close}>
          See them
        </Button>
      </div>
    );
  if (preview)
    return (
      <Check
        p={preview}
        thing={back ? "refund" : "sale"}
        told={yes !== "own"}
        order={asked ? <DayOrderAsk sample={asked} value={dates} onChange={look} /> : null}
        busy={busy}
        back={() => setPreview(undefined)}
        go={() =>
          void run<Done>(
            "/imports",
            { confirmed: true },
            (d) => (setDone(d), void qc.invalidateQueries({ queryKey: ["offline", path] })),
          )
        }
      />
    );

  return (
    <div className="grid gap-6">
      <DialogHeader>
        <DialogTitle className="text-xl">Upload a spreadsheet</DialogTitle>
        <DialogDescription>
          {back
            ? "One row for each refund, with the order it is for."
            : "One row for each sale. Leave out orders placed on your site, which are here already."}
        </DialogDescription>
      </DialogHeader>
      <div>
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
            <span className="font-medium">{file ? file.name : "Drop a CSV file here, or choose one"}</span>
            {file && (
              <span className="ml-2 text-sm text-muted-foreground underline underline-offset-4">Choose another</span>
            )}
          </span>
          <input
            ref={input}
            type="file"
            accept=".csv,text/csv"
            aria-label="CSV file"
            className="sr-only"
            onChange={(e) => void choose(e.currentTarget.files?.[0])}
          />
        </label>
        {!file && (
          <Button type="button" variant="link" className="mt-1 h-auto px-0 font-normal" onClick={template}>
            <Download /> Start from a template
          </Button>
        )}
      </div>
      {file && (
        <div className="grid animate-in gap-6 duration-200 ease-out fade-in slide-in-from-top-2">
          <Field>
            <FieldLabel id="rows-are">What is each row?</FieldLabel>
            <ToggleGroup
              type="single"
              variant="outline"
              spacing={2}
              value={back ? "refund" : "sale"}
              onValueChange={(v) => v && setEvent(v === "refund" ? "Order Refunded" : usual.event)}
              aria-labelledby="rows-are"
              className="flex w-full flex-wrap"
            >
              {[
                ["sale", "A sale"],
                ["refund", "A refund"],
              ].map(([v, label]) => (
                <ToggleGroupItem
                  key={v}
                  value={v!}
                  className="px-4 data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                >
                  {label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
          <Where value={place} onChange={setPlace} />
          <Field>
            <FieldLabel>Which column holds what?</FieldLabel>
            <div className="divide-y rounded-lg border bg-card">
              {ROLES.map((r) => (
                <div
                  key={r.id}
                  className="grid items-center gap-x-4 gap-y-1.5 px-4 py-2 sm:grid-cols-[11rem_minmax(0,1fr)]"
                >
                  <span className={cn("text-sm", roles[r.id] ? "font-medium" : "text-muted-foreground")}>
                    {r.label}
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    <Select
                      value={roles[r.id] ?? NONE}
                      onValueChange={(c) =>
                        setRoles((all) => ({
                          ...Object.fromEntries(Object.entries(all).filter(([k, v]) => k !== r.id && v !== c)),
                          ...(c !== NONE && { [r.id]: c }),
                        }))
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label={`Column with the ${r.label.toLowerCase()}`}
                        className="w-52 max-w-full"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE} className="text-muted-foreground">
                          Not in this file
                        </SelectItem>
                        {file.columns.map((c) => (
                          <SelectItem key={c} value={c}>
                            {c}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {r.id === "click" && roles.click && (
                      <Select value={click} onValueChange={setClick}>
                        <SelectTrigger size="sm" aria-label="Whose click id" className="w-44">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {keptClicks.map((k) => (
                            <SelectItem key={k.id} value={k.id}>
                              {[k.platform.name, k.from].filter(Boolean).join(", ")} ({k.id})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                    {r.id === "currency" && !roles.currency && (
                      <span className="flex items-center gap-2 text-sm text-muted-foreground">
                        All in{" "}
                        <CurrencyPicker
                          short
                          label="Currency"
                          value={currency ?? usual.currency}
                          onChange={(c) => c && setCurrency(c)}
                        />
                      </span>
                    )}
                  </span>
                </div>
              ))}
            </div>
            <FieldDescription>
              {back
                ? "The order number is what ties a refund to its sale, and to who it was."
                : "An email or a phone is what ties a sale to a visit. The more rows have one, the more you learn."}
            </FieldDescription>
          </Field>
          <Permission value={yes} onChange={setYes} columns={file.columns} column={yesColumn} onColumn={setYesColumn} />
          <Reveal label={`Counted as ${event}`}>
            <div className="mt-2">
              <EventPicker
                label="What each row counts as"
                value={event}
                onChange={setEvent}
                className="w-full max-w-sm"
              />
            </div>
          </Reveal>
        </div>
      )}
      {problem && <FieldError>{problem}</FieldError>}
      {file && (
        <DialogFooter>
          <Button disabled={busy} onClick={check}>
            Check it <ArrowRight />
          </Button>
        </DialogFooter>
      )}
    </div>
  );
}

// What the file would do, before it does it.
function Check({
  p,
  thing,
  told,
  order,
  busy,
  back,
  go,
}: {
  p: Preview;
  thing: "sale" | "refund";
  told: boolean;
  order: ReactNode;
  busy: boolean;
  back: () => void;
  go: () => void;
}) {
  const good = p.total - p.blocked;
  const bad = p.rows.filter((r) => r.issues.length);
  const old = told ? p.tools.filter((t) => t.tooOld) : [];
  return (
    <div className="grid gap-6">
      <DialogHeader>
        <DialogTitle className="text-xl">
          {good ? `${plural(good, thing)} ready to bring in` : "No row can be brought in"}
        </DialogTitle>
        <DialogDescription>
          {p.value > 0 &&
            `${money(p.value, p.currency)}${p.unrated.length ? ` and more in ${p.unrated.join(", ")}` : ""}${p.from && !p.ask ? ", " : ""}`}
          {!p.ask &&
            p.from &&
            (day(p.from) === day(p.to!) ? `all on ${day(p.from)}` : `from ${day(p.from)} to ${day(p.to!)}`)}
          . Nothing has been brought in yet.
        </DialogDescription>
      </DialogHeader>
      {order}
      {good > 0 && !p.ask && thing === "sale" && (
        <ul aria-label="What we found" className="grid gap-3 sm:grid-cols-2">
          <Found
            n={p.match.known}
            of={good}
            title="are people we know"
            text={
              p.match.known
                ? "Matched by email, phone or ad click."
                : "New to you, so there is no visit to tie them to."
            }
          />
          <Found
            n={p.match.clicked}
            of={good}
            title="clicked an ad first"
            text={
              p.match.clicked
                ? Object.entries(p.match.clicks)
                    .map(([k, n]) => `${count(n)} from ${k}`)
                    .join(", ")
                : "None in the 90 days before they bought."
            }
          />
        </ul>
      )}
      {(old.length > 0 || p.blocked > 0) && (
        <ul className="grid gap-2 rounded-lg bg-caution-soft px-4 py-3 text-sm">
          {old.map((t) => (
            <li key={t.destination} className="flex gap-2.5">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-caution" aria-hidden />
              <span>
                {t.title} won&apos;t take {count(t.tooOld)} of them, as they happened too long ago. They still count
                here.
              </span>
            </li>
          ))}
          {p.blocked > 0 && (
            <li className="flex gap-2.5">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-caution" aria-hidden />
              <div>
                {plural(p.blocked, "row")} will be left out.
                {bad.length > 0 && (
                  <Reveal label="See which">
                    <ul className="mt-1.5 grid gap-1" aria-label="Rows with problems">
                      {bad.slice(0, 20).map((r) => (
                        <li key={r.line}>
                          Row {r.line}, {r.issues.map((i) => i.message).join(", ")}
                        </li>
                      ))}
                    </ul>
                  </Reveal>
                )}
              </div>
            </li>
          )}
        </ul>
      )}
      <DialogFooter>
        <Button variant="ghost" onClick={back}>
          Change something
        </Button>
        <Button disabled={busy || !good || !!p.ask} onClick={go}>
          Bring in {plural(good, thing)}
        </Button>
      </DialogFooter>
    </div>
  );
}
