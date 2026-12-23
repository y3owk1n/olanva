import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  BadgeCheck,
  CircleCheck,
  Download,
  FileSpreadsheet,
  Phone,
  PencilLine,
  Plug,
  Store,
  Tag,
  TriangleAlert,
  Upload,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/app/shell";
import { EventPicker } from "@/components/event-picker";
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
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { call, get } from "@/lib/api";
import { ago, count, plural } from "@/lib/format";
import { DayOrderAsk, type DayOrder } from "@/components/day-order";
import { CurrencyPicker } from "@/components/currency-picker";
import { money } from "@/lib/insights";
import { useMoney } from "@/lib/money";
import { useAsked } from "@/lib/asked";
import { cn } from "@/lib/utils";
import { can, Failed, showError, useDraft, useWorkspace } from "@/lib/workspace";

type Place = "store" | "phone" | "other";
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
type Preview = {
  // A date that reads two ways.
  ask: string | null;
  total: number;
  blocked: number;
  value: number;
  currency: string | null;
  unrated: string[];
  from: string | null;
  to: string | null;
  match: { known: number; clicked: number; clicks: Record<string, number> };
  tools: { destination: string; title: string; going: number; tooOld: number; needs: string[] }[];
  rows: { line: number; event: Record<string, any> | null; issues: { column?: string; message: string }[] }[];
};
type Done = { imported: number; skipped: number };

const PLACES: { id: Place; label: string; icon: LucideIcon }[] = [
  { id: "store", label: "In a store", icon: Store },
  { id: "phone", label: "By phone", icon: Phone },
  { id: "other", label: "Somewhere else", icon: Tag },
];
const PLACE: Record<string, string> = { store: "in a store", phone: "by phone", other: "elsewhere" };
const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" });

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

// What a sale needs, each filled by one column. Asked this way round, a file's other columns can
// be left alone.
const ROLES = [
  { id: "email", label: "Email", target: "email", like: /e-?mail/i },
  { id: "phone", label: "Phone", target: "phone", like: /phone|mobile|\btel\b/i },
  {
    id: "click",
    label: "Ad click id",
    target: "click",
    like: /gclid|gbraid|wbraid|msclkid|ttclid|li_fat_id|oppref|click.?id/i,
  },
  { id: "when", label: "Date", target: "timestamp", like: /date|when|time|closed|sold/i },
  { id: "amount", label: "Amount", target: "amount", like: /amount|total|value|price|revenue|sum/i },
  { id: "currency", label: "Currency", target: "currency", like: /currency/i },
  { id: "order", label: "Order or receipt number", target: "id", like: /order|receipt|invoice|deal|ref|^id$|number/i },
] as const;
type Role = (typeof ROLES)[number]["id"];
const NONE = " none";
const CLICKS = ["gclid", "gbraid", "wbraid", "msclkid", "ttclid", "li_fat_id", "oppref"] as const;
const CLICK_LABEL: Record<(typeof CLICKS)[number], string> = {
  gclid: "Google (gclid)",
  gbraid: "Google, iOS app (gbraid)",
  wbraid: "Google, iOS web (wbraid)",
  msclkid: "Microsoft (msclkid)",
  ttclid: "TikTok (ttclid)",
  li_fat_id: "LinkedIn (li_fat_id)",
  oppref: "ChatGPT (oppref)",
};

// The first line's columns, quotes and all. The server reads the rest.
function columnsOf(text: string): string[] {
  const line = text.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] ?? "";
  return [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)]
    .map((m) => (m[1]?.replaceAll('""', '"') ?? m[2] ?? "").trim())
    .filter(Boolean);
}

type Yes = "agreed" | "column" | "own";
// Whether these people may be told of to ad tools. It is a person's own say, so nothing is picked for them.
function Permission({
  value,
  onChange,
  columns,
  column,
  onColumn,
}: {
  value: Yes | undefined;
  onChange: (v: Yes) => void;
  columns?: string[];
  column?: string | undefined;
  onColumn?: (c: string) => void;
}) {
  return (
    <Field>
      <FieldLabel id="may">May your ad tools learn of {columns ? "these people" : "this person"}?</FieldLabel>
      <RadioGroup aria-labelledby="may" value={value ?? ""} onValueChange={(v) => onChange(v as Yes)} className="gap-3">
        <div className="flex items-start gap-2.5">
          <RadioGroupItem value="agreed" id="may-agreed" className="mt-0.5" />
          <Label htmlFor="may-agreed" className="font-normal">
            Yes, {columns ? "they all" : "they"} agreed to marketing
          </Label>
        </div>
        {columns && (
          <div className="flex flex-wrap items-center gap-2.5">
            <RadioGroupItem value="column" id="may-column" />
            <Label htmlFor="may-column" className="font-normal">
              A column says yes or no
            </Label>
            {value === "column" && (
              <Select value={column ?? ""} onValueChange={(c) => onColumn?.(c)}>
                <SelectTrigger size="sm" aria-label="Column with yes or no" className="w-44">
                  <SelectValue placeholder="Which one" />
                </SelectTrigger>
                <SelectContent>
                  {columns.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        )}
        <div className="flex items-start gap-2.5">
          <RadioGroupItem value="own" id="may-own" className="mt-0.5" />
          <Label htmlFor="may-own" className="grid gap-0.5 font-normal">
            No, or I haven&apos;t asked
            <span className="text-muted-foreground">They count in your own numbers and go to no ad tool.</span>
          </Label>
        </div>
      </RadioGroup>
    </Field>
  );
}

// The purposes ad tools here ask for, else marketing.
function usePurposes() {
  const d = useDraft().data?.config.destinations ?? {};
  const asked = [...new Set(Object.values(d).flatMap((x) => x.purposes))].filter((p) => p !== "analytics");
  return asked.length ? asked : ["marketing"];
}
const basisOf = (yes: Yes, purposes: string[]) =>
  yes === "agreed"
    ? { basis: { kind: "consent_elsewhere", purposes: [...new Set(["analytics", ...purposes])] } }
    : yes === "own"
      ? { basis: { kind: "legitimate_interest", purposes: ["analytics"] } }
      : {};

function Where({ value, onChange }: { value: Place | undefined; onChange: (p: Place) => void }) {
  return (
    <Field>
      <FieldLabel id="where">Where did it happen?</FieldLabel>
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={2}
        value={value ?? ""}
        onValueChange={(v) => v && onChange(v as Place)}
        aria-labelledby="where"
        className="flex w-full flex-wrap"
      >
        {PLACES.map((p) => (
          <ToggleGroupItem
            key={p.id}
            value={p.id}
            className="px-4 data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
          >
            <p.icon aria-hidden /> {p.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </Field>
  );
}

function useUsual() {
  const { ws } = useWorkspace();
  return { event: ws.kind === "leads" ? "Deal Won" : "Order Completed", currency: useMoney().data?.currency ?? "USD" };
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

function FromFile({ close }: { close: () => void }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const usual = useUsual();
  const purposes = usePurposes();
  const [file, setFile] = useState<{ name: string; text: string; columns: string[] }>();
  const [over, setOver] = useState(false);
  const [place, setPlace] = useState<Place>();
  const [event, setEvent] = useState(usual.event);
  const [roles, setRoles] = useState<Partial<Record<Role, string>>>({});
  const [click, setClick] = useState<(typeof CLICKS)[number]>("gclid");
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
    setClick(CLICKS.find((k) => guess.click?.toLowerCase().includes(k)) ?? "gclid");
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
                      <Select value={click} onValueChange={(v) => setClick(v as typeof click)}>
                        <SelectTrigger size="sm" aria-label="Whose click id" className="w-44">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {CLICKS.map((k) => (
                            <SelectItem key={k} value={k}>
                              {CLICK_LABEL[k]}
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

function Found({ n, of, title, text }: { n: number; of: number; title: string; text: ReactNode }) {
  return (
    <li className="rounded-lg border bg-card p-4">
      <p>
        <span className="font-display text-2xl leading-none font-semibold tabular-nums">{count(n)}</span>{" "}
        <span className="text-muted-foreground">of {count(of)}</span> {title}
      </p>
      <span aria-hidden className="mt-3 block h-2 overflow-hidden rounded-full bg-secondary">
        <span
          className="block h-full rounded-full bg-flow transition-[width] duration-500 ease-out"
          style={{ width: `${(n / of) * 100}%` }}
        />
      </span>
      <p className="mt-2 text-sm text-muted-foreground">{text}</p>
    </li>
  );
}

const quoted = (v: string) => `"${v.replaceAll('"', '""')}"`;
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

function ByHand({ close }: { close: () => void }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const usual = useUsual();
  const purposes = usePurposes();
  const [place, setPlace] = useState<Place>("phone");
  const [who, setWho] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<string>();
  const [when, setWhen] = useState(today);
  const [yes, setYes] = useState<Yes>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    const mail = who.includes("@");
    if (!who.trim()) return setProblem("Add their email or phone, so the sale can be tied to them.");
    if (!yes) return setProblem("Say whether your ad tools may learn of this person.");
    const at = new Date(when);
    if (Number.isNaN(at.getTime()) || at.getTime() > Date.now() + 60_000)
      return setProblem("Pick when it happened, not a time to come.");
    // One row of the same file import, with an id of its own so two alike both count.
    const csv = `id,who,amount,when\n${crypto.randomUUID()},${quoted(who.trim())},${quoted(amount.trim())},${at.toISOString()}\n`;
    const spec = {
      type: "track",
      event: usual.event,
      offline: place,
      currency: currency ?? usual.currency,
      columns: { id: "id", who: mail ? "email" : "phone", amount: "amount", when: "timestamp" },
      ...basisOf(yes, purposes),
    };
    setBusy(true);
    try {
      const { rows, blocked, match } = await call<Preview>("POST", `${path}/imports/preview`, { csv, spec });
      if (blocked) return setProblem(`${rows[0]!.issues[0]!.message}.`);
      await call<Done>("POST", `${path}/imports`, {
        csv,
        file: `Written down, ${PLACE[place]}`,
        spec,
        confirmed: true,
      });
      toast.success(
        match.clicked
          ? `Saved. They clicked a ${Object.keys(match.clicks)[0]} ad first.`
          : match.known
            ? "Saved. They visited your site before."
            : "Saved. They're new to you.",
      );
      void qc.invalidateQueries({ queryKey: ["offline", path] });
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
        <DialogTitle className="text-xl">Write one down</DialogTitle>
        <DialogDescription>A sale that happened off your site.</DialogDescription>
      </DialogHeader>
      <Where value={place} onChange={setPlace} />
      <Field>
        <FieldLabel htmlFor="who">Their email or phone</FieldLabel>
        <Input
          id="who"
          value={who}
          onChange={(e) => setWho(e.target.value)}
          placeholder="ann@example.com or +1 415 555 0123"
          autoComplete="off"
        />
      </Field>
      <div className="grid gap-6 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="amount">How much?</FieldLabel>
          <div className="flex gap-2">
            <Input
              id="amount"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              inputMode="decimal"
              placeholder="120.00"
            />
            <CurrencyPicker
              short
              label="Currency"
              value={currency ?? usual.currency}
              onChange={(c) => c && setCurrency(c)}
            />
          </div>
        </Field>
        <Field>
          <FieldLabel htmlFor="when">When?</FieldLabel>
          <Input id="when" type="datetime-local" value={when} max={today()} onChange={(e) => setWhen(e.target.value)} />
        </Field>
      </div>
      <Permission value={yes} onChange={setYes} />
      {problem && <FieldError>{problem}</FieldError>}
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          Save the sale
        </Button>
      </DialogFooter>
    </form>
  );
}
