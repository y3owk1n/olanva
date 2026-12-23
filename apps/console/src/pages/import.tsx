import { useState } from "react";
import { Link } from "react-router";
import { DEFAULT_CONSENT, type ConsentItem } from "@olanva/consent";
import { ArrowLeft, CircleCheck, TriangleAlert, Upload } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/app/shell";
import { DayOrderAsk, type DayOrder } from "@/components/day-order";
import { call } from "@/lib/api";
import { Failed, showError, useDraft, useWorkspace } from "@/lib/workspace";

type Kind =
  | "skip"
  | "id"
  | "email"
  | "phone"
  | "userId"
  | "anonymousId"
  | "timestamp"
  | "event"
  | "consentAt"
  | "trait"
  | "property"
  | "externalId"
  | "consent";
const KINDS: [Kind, string][] = [
  ["skip", "Leave out"],
  ["id", "Row id"],
  ["email", "Email"],
  ["phone", "Phone"],
  ["userId", "User id"],
  ["anonymousId", "Anonymous id"],
  ["externalId", "Id in another tool"],
  ["trait", "Trait"],
  ["property", "Property"],
  ["timestamp", "When it happened"],
  ["event", "Event name"],
  ["consent", "Consent for a purpose"],
  ["consentAt", "When consent was given"],
];
const NAMED = new Set<Kind>(["trait", "property", "externalId", "consent"]);
const BASES: [string, string][] = [
  ["", "A column in the file"],
  ["contract", "A contract with each person"],
  ["legitimate_interest", "Legitimate interest"],
  ["consent_elsewhere", "Consent given elsewhere"],
];

type Preview = {
  ask: string | null;
  columns: string[];
  total: number;
  blocked: number;
  rows: { line: number; event: Record<string, any> | null; issues: { column?: string; message: string }[] }[];
};
type Done = { imported: number; skipped: number; problems: { line: number; issues: { message: string }[] }[] };

// The header line only, quotes and all, to offer a choice per column. The server reads the rest.
function header(text: string): string[] {
  const line = text.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] ?? "";
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') ((field += '"'), i++);
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") (out.push(field.trim()), (field = ""));
    else field += c;
  }
  out.push(field.trim());
  return out.filter(Boolean);
}

const slug = (s: string) =>
  s
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^(\d)/, "c$1")
    .slice(0, 64) || "field";

// A first guess from the column's name. The marketer changes what is wrong.
function guess(column: string, type: "identify" | "track"): { kind: Kind; name: string } {
  const c = column.toLowerCase();
  const kind: Kind = /e-?mail/.test(c)
    ? "email"
    : /phone|mobile/.test(c)
      ? "phone"
      : /^user.?id$/.test(c)
        ? "userId"
        : /^(id|.* id)$/.test(c) && type === "track"
          ? "id"
          : /^(time|timestamp|date|when)$/.test(c)
            ? "timestamp"
            : /consent|opt.?in/.test(c)
              ? "consent"
              : type === "track"
                ? "property"
                : "trait";
  return { kind, name: kind === "consent" ? "marketing" : slug(column) };
}

// B188: a CSV mapped column by column, previewed, then imported on confirm.
export function ImportPage() {
  const { path } = useWorkspace();
  const draft = useDraft();
  const [file, setFile] = useState<{ name: string; text: string; columns: string[] }>();
  const [type, setType] = useState<"identify" | "track">("identify");
  const [map, setMap] = useState<Record<string, { kind: Kind; name: string }>>({});
  const [event, setEvent] = useState("");
  const [basis, setBasis] = useState("");
  const [purposes, setPurposes] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [done, setDone] = useState<Done>();
  const [dates, setDates] = useState<DayOrder>();
  const [asked, setAsked] = useState("");
  const [busy, setBusy] = useState(false);

  if (draft.error) return <Failed error={draft.error} retry={() => draft.refetch()} />;
  const known = ((draft.data?.config.consent as ConsentItem | undefined) ?? DEFAULT_CONSENT).purposes;

  // Any change makes the preview stale, so the import always matches what was shown.
  const changed =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setPreview(undefined);
      setDone(undefined);
    };
  const spec = (order = dates) => ({
    type,
    ...(order && { dates: order }),
    ...(type === "track" && event && { event }),
    columns: Object.fromEntries(
      Object.entries(map).map(([c, t]) => [c, NAMED.has(t.kind) ? `${t.kind}.${t.name}` : t.kind]),
    ),
    ...(basis && { basis: { kind: basis, purposes } }),
  });

  async function choose(f: File | undefined) {
    if (!f) return;
    const text = await f.text();
    const columns = header(text);
    setFile({ name: f.name, text, columns });
    setMap(Object.fromEntries(columns.map((c) => [c, guess(c, type)])));
    setPreview(undefined);
    setDone(undefined);
    setDates(undefined);
    setAsked("");
  }
  function look(order = dates) {
    setDates(order);
    void run<Preview>("/imports/preview", {}, (p) => (setPreview(p), setAsked(p.ask ?? (order ? asked : ""))), order);
  }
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

  const person = (e: Record<string, any>) =>
    e["traits"]?.email ??
    e["context"]?.traits?.email ??
    e["traits"]?.phone ??
    e["context"]?.traits?.phone ??
    e["userId"] ??
    e["anonymousId"] ??
    e["context"]?.externalIds?.[0]?.id ??
    "";
  const setColumn = (c: string, t: { kind: Kind; name: string }) => changed(setMap)({ ...map, [c]: t });
  return (
    <>
      <Link
        to="../settings?tab=sources"
        relative="path"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Sources
      </Link>
      <PageHeader title="Import a file" lede="People or events from a CSV file, as if a connected app had sent them." />
      <ol className="grid max-w-4xl grid-cols-[minmax(0,1fr)] gap-4">
        <Step n={1} id="file" title="Choose a file">
          <FieldGroup>
            <Field>
              <label
                htmlFor="csv"
                className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed bg-background/60 px-4 py-6 text-center transition-colors hover:bg-accent/50 has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50"
              >
                <Upload className="size-5 text-muted-foreground" aria-hidden />
                <span className="text-sm font-medium">{file ? file.name : "Choose a CSV file"}</span>
                <span className="text-sm text-muted-foreground">
                  {file
                    ? `${file.columns.length} columns. Choose another to replace it.`
                    : "The first line names the columns. Up to 100,000 rows."}
                </span>
                <input
                  id="csv"
                  type="file"
                  accept=".csv,text/csv"
                  aria-label="CSV file"
                  className="sr-only"
                  onChange={(e) => void choose(e.currentTarget.files?.[0])}
                />
              </label>
            </Field>
            <Field>
              <FieldLabel id="type-label">Each row is</FieldLabel>
              <RadioGroup
                aria-labelledby="type-label"
                value={type}
                onValueChange={(v) => changed(setType)(v as typeof type)}
                className="gap-2.5"
              >
                {(
                  [
                    ["identify", "A person, with their traits"],
                    ["track", "An event a person did"],
                  ] as const
                ).map(([v, label]) => (
                  <div key={v} className="flex items-center gap-2.5">
                    <RadioGroupItem value={v} id={`type-${v}`} />
                    <Label htmlFor={`type-${v}`} className="font-normal">
                      {label}
                    </Label>
                  </div>
                ))}
              </RadioGroup>
            </Field>
            {type === "track" && (
              <Field>
                <FieldLabel htmlFor="event">Event name</FieldLabel>
                <Input
                  id="event"
                  value={event}
                  placeholder="Order Completed"
                  onChange={(e) => changed(setEvent)(e.currentTarget.value)}
                  className="max-w-sm"
                />
                <FieldDescription>Leave empty when a column holds each row&apos;s event name.</FieldDescription>
              </Field>
            )}
          </FieldGroup>
        </Step>

        {file && (
          <Step n={2} id="columns" title="What each column holds">
            <div className="overflow-hidden rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-3">Column</TableHead>
                    <TableHead>Holds</TableHead>
                    <TableHead>Named</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {file.columns.map((c) => {
                    const t = map[c] ?? { kind: "skip", name: slug(c) };
                    return (
                      <TableRow key={c} className={t.kind === "skip" ? "text-muted-foreground" : undefined}>
                        <TableCell className="pl-3 font-medium">{c}</TableCell>
                        <TableCell>
                          <Select value={t.kind} onValueChange={(v) => setColumn(c, { ...t, kind: v as Kind })}>
                            <SelectTrigger size="sm" aria-label={`What ${c} holds`} className="w-40">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {KINDS.map(([k, label]) => (
                                <SelectItem key={k} value={k}>
                                  {label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </TableCell>
                        <TableCell>
                          {NAMED.has(t.kind) &&
                            (t.kind === "consent" ? (
                              <Select value={t.name} onValueChange={(v) => setColumn(c, { ...t, name: v })}>
                                <SelectTrigger size="sm" aria-label={`Purpose of ${c}`} className="w-36">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {[...new Set([t.name, ...known])].map((p) => (
                                    <SelectItem key={p} value={p}>
                                      {p}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            ) : (
                              <Input
                                aria-label={`Name for ${c}`}
                                value={t.name}
                                className="h-8 w-36"
                                onChange={(e) => setColumn(c, { ...t, name: e.currentTarget.value })}
                              />
                            ))}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            <FieldGroup className="mt-5">
              <Field>
                <FieldLabel htmlFor="basis">Where consent comes from</FieldLabel>
                <Select value={basis || "column"} onValueChange={(v) => changed(setBasis)(v === "column" ? "" : v)}>
                  <SelectTrigger id="basis" className="w-full sm:w-72">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {BASES.map(([v, label]) => (
                      <SelectItem key={v || "column"} value={v || "column"}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {!basis && (
                  <FieldDescription>
                    Map a column to consent for a purpose. With no date column, it never outdates a choice made
                    elsewhere.
                  </FieldDescription>
                )}
              </Field>
              {basis && (
                <Field>
                  <FieldLabel id="covers">The purposes it covers</FieldLabel>
                  <div role="group" aria-labelledby="covers" className="flex flex-wrap gap-x-5 gap-y-2">
                    {known.map((p) => (
                      <div key={p} className="flex items-center gap-2">
                        <Checkbox
                          id={`cover-${p}`}
                          checked={purposes.includes(p)}
                          onCheckedChange={(on) =>
                            changed(setPurposes)(on ? [...purposes, p] : purposes.filter((x) => x !== p))
                          }
                        />
                        <Label htmlFor={`cover-${p}`} className="font-normal">
                          {p}
                        </Label>
                      </div>
                    ))}
                  </div>
                </Field>
              )}
            </FieldGroup>
            <div className="mt-5">
              <Button disabled={busy} onClick={() => look()}>
                Preview
              </Button>
            </div>
          </Step>
        )}

        {preview && (
          <Step n={3} id="preview" title={`Check the first ${Math.min(100, preview.total)} of ${preview.total} rows`}>
            {asked && !done && (
              <div className="mb-4">
                <DayOrderAsk sample={asked} value={dates} onChange={look} />
              </div>
            )}
            {preview.blocked > 0 && (
              <Alert className="mb-4 border-caution/40 bg-caution-soft">
                <TriangleAlert className="text-caution" />
                <AlertDescription className="text-foreground">
                  {preview.blocked === 1
                    ? "1 row can't be imported and will be skipped."
                    : `${preview.blocked} rows can't be imported and will be skipped.`}
                </AlertDescription>
              </Alert>
            )}
            <div className="overflow-hidden rounded-lg border">
              <Table aria-label="Preview">
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-3">Line</TableHead>
                    <TableHead>Person</TableHead>
                    <TableHead>Becomes</TableHead>
                    <TableHead>Issues</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.rows.map((r) => (
                    <TableRow key={r.line} className="align-top">
                      <TableCell className="pl-3 tabular-nums text-muted-foreground">{r.line}</TableCell>
                      <TableCell>{r.event ? person(r.event) : ""}</TableCell>
                      <TableCell>
                        {r.event ? (
                          r.event["type"] === "track" ? (
                            r.event["event"]
                          ) : (
                            "A person"
                          )
                        ) : (
                          <span className="text-muted-foreground">Skipped</span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-normal text-fault">
                        {r.issues.map((i) => (i.column ? `${i.column}: ${i.message}` : i.message)).join(". ")}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {done ? (
              <Alert className="mt-4 border-flow/40 bg-flow-soft">
                <CircleCheck className="text-flow" />
                <AlertTitle>
                  {done.imported} rows imported{done.skipped ? `, ${done.skipped} skipped` : ""}.
                </AlertTitle>
                <AlertDescription>They reach profiles and destinations within a minute.</AlertDescription>
              </Alert>
            ) : (
              <div className="mt-4">
                <Button
                  disabled={busy || !!preview.ask || preview.total === preview.blocked}
                  onClick={() => void run<Done>("/imports", { confirmed: true }, setDone)}
                >
                  Import {preview.total - preview.blocked} rows
                </Button>
              </div>
            )}
          </Step>
        )}
      </ol>
    </>
  );
}

function Step({ n, id, title, children }: { n: number; id: string; title: string; children: React.ReactNode }) {
  return (
    <li className="min-w-0 rounded-xl border bg-card p-5">
      <section aria-labelledby={id}>
        <h2 id={id} className="mb-4 flex items-center gap-3 text-lg font-semibold">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm text-primary-foreground tabular-nums">
            {n}
          </span>
          {title}
        </h2>
        {children}
      </section>
    </li>
  );
}
