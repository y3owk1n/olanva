import { STANDARD_EVENTS } from "@olanva/plugin-kit/standard";
import { type ToolFile, VALUES, type ValueId, hostOf, sampleBody, toolFileSchema } from "@olanva/plugin-kit/tool-file";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardPaste, Plus, X } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { Bare } from "@/app/bare";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { purposeLabel } from "@/lib/format";
import { addFile, openFile, ownWork, readFile } from "@/lib/plugin-file";
import { BLANK, type Draft, type FieldRow, type Holds, fromExample, fromFile, nameOf, toFile } from "@/lib/tool-maker";
import { CATEGORY } from "@/lib/tools";
import { cn } from "@/lib/utils";
import { showError, useMe } from "@/lib/workspace";
import { SAYS_IT } from "@/lib/missing";

const GROUPS = [...new Set(VALUES.map((v) => v.group))];

const bump = (v: string) => v.replace(/\d+$/, (n) => String(Number(n) + 1));

// B285: a tool made with no code: where it takes events, its key, and what it gets, with what
// it would get for an order beside it as it is made.
export function ToolMaker() {
  const me = useMe();
  const [params] = useSearchParams();
  const editing = params.get("edit");
  const file = useQuery({
    ...SAYS_IT,
    queryKey: ["tool-file", editing],
    queryFn: async () => toolFileSchema.parse(JSON.parse(await readFile(editing!))),
    enabled: !!editing,
    staleTime: Infinity,
    gcTime: 0,
  });
  if (!me.data) return null;
  if (!me.data.instanceAdmin) return <Navigate to="/tools" replace />;
  return (
    <Bare
      email={me.data.email}
      title={editing ? (file.data ? `Change ${file.data.title}` : "Change a tool") : "Make a tool"}
      lede="No code. Say where it takes events, and pick what it gets."
    >
      {file.error ? (
        <Alert variant="destructive">
          <AlertDescription>{(file.error as Error).message}</AlertDescription>
        </Alert>
      ) : editing && !file.data ? null : (
        <Maker key={editing ?? "new"} was={file.data} />
      )}
    </Bare>
  );
}

function Maker({ was }: { was: ToolFile | undefined }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const shown = useMemo(() => (was ? fromFile(was) : BLANK), [was]);
  const [d, setD] = useState<Draft>(shown ?? BLANK);
  // A file with more in it than the page shows is changed as text, so nothing in it is lost.
  const [text, setText] = useState(shown ? undefined : JSON.stringify(was, null, 2));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (change: Partial<Draft>) => setD((x) => ({ ...x, ...change }));
  const version = was ? bump(was.version) : "1.0.0";
  let made: unknown;
  try {
    made = text === undefined ? toFile(d, version) : JSON.parse(text);
  } catch {
    made = undefined;
  }
  const parsed = toolFileSchema.safeParse(made);
  const issue = (path: string) =>
    tried ? parsed.error?.issues.find((i) => i.path.join(".").startsWith(path))?.message : undefined;
  const file = parsed.data;
  const renamed = !!was && text === undefined && nameOf(d.title) !== was.name;

  async function save() {
    setTried(true);
    if (!file || renamed) return;
    setBusy(true);
    try {
      const blob = new Blob([JSON.stringify(file, null, 2)]);
      const seen = await openFile(blob);
      // A new one never quietly takes another's place.
      if (!was && seen.here)
        throw new Error(`You already have a tool called ${file.title}. Change that one, or give this another name`);
      await addFile(blob, seen, ownWork(seen));
      await qc.invalidateQueries({ queryKey: ["plugins"] });
      toast.success(was ? `${file.title} is changed` : `${file.title} is ready to set up`);
      void navigate(`/tools?package=${encodeURIComponent(file.name)}`);
    } catch (e) {
      showError(e);
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1fr)_23rem]">
      <form
        noValidate
        className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {text !== undefined ? (
          <Part title="The tool file" lede="It holds more than the form can show, so change it here.">
            <Textarea
              aria-label="Tool file"
              value={text}
              onChange={(e) => setText(e.target.value)}
              spellCheck={false}
              className="min-h-[32rem] font-mono text-sm"
            />
            {!parsed.success && (
              <p role="alert" className="text-sm text-destructive">
                {made === undefined
                  ? "That isn't JSON yet."
                  : `${parsed.error.issues[0]!.path.join(".")}: ${parsed.error.issues[0]!.message}`}
              </p>
            )}
          </Part>
        ) : (
          <>
            {!was && <Example onRead={(x) => set(x)} />}
            <Part title="The tool">
              <Field data-invalid={!!issue("title") || !!issue("name") || renamed || undefined}>
                <FieldLabel htmlFor="tool-title">What is it called?</FieldLabel>
                <Input
                  id="tool-title"
                  value={d.title}
                  onChange={(e) => set({ title: e.target.value })}
                  placeholder="Acme Rewards"
                  maxLength={60}
                  className="max-w-sm"
                />
                {renamed ? (
                  <FieldError>
                    Its name is how your workspaces know it. Keep it as {was.title}, or make a new tool.
                  </FieldError>
                ) : (
                  (issue("title") || issue("name")) && <FieldError>Give it a name with a letter in it.</FieldError>
                )}
              </Field>
              <Field>
                <FieldLabel htmlFor="tool-kind">What is it for?</FieldLabel>
                <Select value={d.category} onValueChange={(v) => set({ category: v as Draft["category"] })}>
                  <SelectTrigger id="tool-kind" className="w-56">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(["messaging", "ads", "analytics", "other"] as const).map((k) => (
                      <SelectItem key={k} value={k}>
                        {CATEGORY[k]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="tool-consent">Visitors have to allow</FieldLabel>
                <Select value={d.consent} onValueChange={(v) => set({ consent: v })}>
                  <SelectTrigger id="tool-consent" className="w-56">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[...new Set(["marketing", "analytics", "personalization", d.consent])].map((p) => (
                      <SelectItem key={p} value={p}>
                        {purposeLabel(p)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </Part>

            <Part title="Where it takes events" lede="Its docs call this the API, the endpoint or the webhook address.">
              <Field data-invalid={!!issue("request.url") || undefined}>
                <FieldLabel htmlFor="tool-url">Address</FieldLabel>
                <Input
                  id="tool-url"
                  value={d.url}
                  onChange={(e) => set({ url: e.target.value })}
                  placeholder="https://api.acme.com/v1/events"
                  inputMode="url"
                  autoCapitalize="off"
                  spellCheck={false}
                />
                {issue("request.url") && <FieldError>Give its whole address, starting with https.</FieldError>}
              </Field>
              <Field>
                <FieldLabel htmlFor="tool-key">Its key</FieldLabel>
                <Select
                  value={d.key.how}
                  onValueChange={(v) => set({ key: { ...d.key, how: v as Draft["key"]["how"] } })}
                >
                  <SelectTrigger id="tool-key" className="w-full max-w-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="bearer">A bearer token, the usual way</SelectItem>
                    <SelectItem value="header">A key in a header of its own</SelectItem>
                    <SelectItem value="none">None, the address is enough</SelectItem>
                  </SelectContent>
                </Select>
                <FieldDescription>
                  {d.key.how === "none"
                    ? "Anyone who has the address could send to it, so keep it to yourself."
                    : "Each workspace gives its own key when it sets the tool up. It is kept secret, and never in this file."}
                </FieldDescription>
              </Field>
              {d.key.how === "header" && (
                <div className="flex flex-wrap gap-3">
                  <Field className="max-w-56" data-invalid={!!issue("request.headers") || undefined}>
                    <FieldLabel htmlFor="tool-header">Header</FieldLabel>
                    <Input
                      id="tool-header"
                      value={d.key.header}
                      onChange={(e) => set({ key: { ...d.key, header: e.target.value } })}
                      spellCheck={false}
                    />
                  </Field>
                  <Field className="max-w-56">
                    <FieldLabel htmlFor="tool-prefix">Before the key</FieldLabel>
                    <Input
                      id="tool-prefix"
                      value={d.key.prefix}
                      onChange={(e) => set({ key: { ...d.key, prefix: e.target.value } })}
                      placeholder="Nothing"
                      spellCheck={false}
                    />
                  </Field>
                </div>
              )}
            </Part>

            <Part
              title="What it gets"
              lede="Its name for each thing, and what goes in it. Dots make a field inside a field, such as customer.email."
            >
              <Fields rows={d.fields} onChange={(fields) => set({ fields })} tried={tried} />
              {issue("request.body") && <p className="text-sm text-destructive">{issue("request.body")}</p>}
            </Part>

            <Part title="Which events">
              <ToggleGroup
                type="single"
                variant="outline"
                value={d.events ? "some" : "all"}
                onValueChange={(v) => v && set({ events: v === "all" ? null : [{ event: "Order Completed", as: "" }] })}
                aria-label="Which events"
              >
                <ToggleGroupItem value="all" className="px-4">
                  Everything you track
                </ToggleGroupItem>
                <ToggleGroupItem value="some" className="px-4">
                  Only some
                </ToggleGroupItem>
              </ToggleGroup>
              {d.events && (
                <Events rows={d.events} onChange={(events) => set({ events: events.length ? events : null })} />
              )}
            </Part>
          </>
        )}
        <div className="flex flex-wrap items-center gap-4">
          <Button type="submit" disabled={busy}>
            {busy && <Spinner />} {was ? "Save it" : "Add this tool"}
          </Button>
          <Button asChild variant="ghost">
            <Link to="/tools">Cancel</Link>
          </Button>
          {tried && !file && text === undefined && (
            <p className="text-sm text-destructive">Something above needs a look.</p>
          )}
        </div>
      </form>

      <Preview file={file} draft={text === undefined ? d : undefined} />
    </div>
  );
}

function Part({ title, lede, children }: { title: string; lede?: string; children: ReactNode }) {
  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-5 rounded-xl border bg-card p-5 md:p-6">
      <div>
        <h2 className="text-xl font-semibold">{title}</h2>
        {lede && <p className="mt-1 text-sm text-muted-foreground">{lede}</p>}
      </div>
      {children}
    </section>
  );
}

// The quick way in: the example every tool's docs give.
function Example({ onRead }: { onRead: (d: Partial<Draft>) => void }) {
  const [text, setText] = useState("");
  const [said, setSaid] = useState<{ ok: boolean; text: string }>();
  function read(value: string) {
    setText(value);
    if (!value.trim()) return setSaid(undefined);
    const x = fromExample(value);
    if (!x)
      return setSaid({
        ok: false,
        text: "That doesn't start with curl. Look for an example that does, often under a tab named cURL or Shell.",
      });
    onRead(x);
    const n = x.fields?.length ?? 0;
    setSaid({
      ok: true,
      text: `Filled in below${n ? `, with ${n} ${n === 1 ? "field" : "fields"}` : ""}. Check what each one holds. The example's own key was left out.`,
    });
  }
  return (
    <Collapsible className="rounded-xl border bg-card p-5 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <p className="min-w-0 flex-1 basis-72">
          <span className="font-semibold">Have the tool&apos;s docs open?</span>{" "}
          <span className="text-muted-foreground">
            Paste the example that starts with curl, and most of this fills itself in.
          </span>
        </p>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="outline">
            <ClipboardPaste /> Paste an example
          </Button>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <div className="pt-4">
          <Textarea
            aria-label="Example from the tool's docs"
            value={text}
            onChange={(e) => read(e.target.value)}
            placeholder="curl -X POST https://api.acme.com/v1/events ..."
            spellCheck={false}
            className="min-h-32 font-mono text-sm"
          />
          {said && (
            <p role="status" className={cn("mt-2 text-sm", said.ok ? "text-flow" : "text-muted-foreground")}>
              {said.text}
            </p>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

const pickOf = (h: Holds) => (h.kind === "value" ? h.value : h.kind);

function Fields({ rows, onChange, tried }: { rows: FieldRow[]; onChange: (r: FieldRow[]) => void; tried: boolean }) {
  const change = (i: number, x: Partial<FieldRow>) => onChange(rows.map((r, k) => (k === i ? { ...r, ...x } : r)));
  return (
    <div className="grid gap-3">
      <ul aria-label="Fields" className="grid gap-3">
        {rows.map((r, i) => (
          <li
            key={i}
            className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 border-b pb-3 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto] sm:border-b-0 sm:pb-0"
          >
            <Input
              aria-label={`Field ${i + 1} name`}
              value={r.name}
              onChange={(e) => change(i, { name: e.target.value })}
              placeholder="Its name for it"
              aria-invalid={(tried && !r.name.trim()) || undefined}
              spellCheck={false}
              autoCapitalize="off"
            />
            <div className="flex min-w-0 gap-2 max-sm:order-last max-sm:col-span-2">
              <Select
                value={pickOf(r.holds)}
                onValueChange={(v) =>
                  change(i, {
                    holds:
                      v === "text"
                        ? { kind: "text", text: "" }
                        : v === "detail"
                          ? { kind: "detail", name: "" }
                          : { kind: "value", value: v as ValueId },
                    ...(v === "text" && { must: false }),
                  })
                }
              >
                <SelectTrigger aria-label={`Field ${i + 1} holds`} className="min-w-0 flex-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {GROUPS.map((g) => (
                    <SelectGroup key={g}>
                      <SelectLabel>{g}</SelectLabel>
                      {VALUES.filter((v) => v.group === g).map((v) => (
                        <SelectItem key={v.id} value={v.id}>
                          {v.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                  <SelectGroup>
                    <SelectLabel>Something else</SelectLabel>
                    <SelectItem value="detail">Other detail</SelectItem>
                    <SelectItem value="text">Fixed text</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              {r.holds.kind === "detail" && (
                <Input
                  aria-label={`Field ${i + 1} detail`}
                  value={r.holds.name}
                  onChange={(e) => change(i, { holds: { kind: "detail", name: e.target.value.trim() } })}
                  placeholder="coupon"
                  spellCheck={false}
                  className="min-w-0 flex-1"
                />
              )}
              {r.holds.kind === "text" && (
                <Input
                  aria-label={`Field ${i + 1} text`}
                  value={r.holds.text}
                  onChange={(e) => change(i, { holds: { kind: "text", text: e.target.value } })}
                  placeholder="Text"
                  className="min-w-0 flex-1"
                />
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Remove ${r.name || `field ${i + 1}`}`}
              disabled={rows.length === 1}
              onClick={() => onChange(rows.filter((_, k) => k !== i))}
            >
              <X />
            </Button>
            {r.holds.kind !== "text" && (
              <label className="flex w-fit items-center gap-2 text-sm text-muted-foreground max-sm:col-span-2 sm:col-start-2 sm:-mt-1">
                <Checkbox checked={r.must} onCheckedChange={(on) => change(i, { must: on === true })} /> Send nothing
                without it
              </label>
            )}
          </li>
        ))}
      </ul>
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onChange([...rows, { name: "", holds: { kind: "value", value: "order.value" }, must: false }])}
        >
          <Plus /> Add a field
        </Button>
      </div>
    </div>
  );
}

function Events({
  rows,
  onChange,
}: {
  rows: { event: string; as: string }[];
  onChange: (r: { event: string; as: string }[]) => void;
}) {
  const known = [...STANDARD_EVENTS, "Lead Qualified", "Deal Won"].filter((e) => !rows.some((r) => r.event === e));
  return (
    <div className="grid gap-3">
      <ul aria-label="Events it takes" className="grid gap-2">
        {rows.map((r, i) => (
          <li key={r.event} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto] items-center gap-2">
            <span className="truncate font-medium">{r.event}</span>
            <Input
              aria-label={`Its name for ${r.event}`}
              value={r.as}
              onChange={(e) => onChange(rows.map((x, k) => (k === i ? { ...x, as: e.target.value } : x)))}
              placeholder={`Its name for it, or ${r.event}`}
              spellCheck={false}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Remove ${r.event}`}
              onClick={() => onChange(rows.filter((_, k) => k !== i))}
            >
              <X />
            </Button>
          </li>
        ))}
      </ul>
      <Select value="" onValueChange={(event) => onChange([...rows, { event, as: "" }])}>
        <SelectTrigger aria-label="Add an event" className="w-56">
          <SelectValue placeholder="Add an event" />
        </SelectTrigger>
        <SelectContent>
          {known.map((e) => (
            <SelectItem key={e} value={e}>
              {e}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

// What the tool would get for an order, as each field is chosen.
function Preview({ file, draft }: { file: ToolFile | undefined; draft: Draft | undefined }) {
  const body = file?.request.body ?? (draft ? (toFile(draft) as ToolFile).request.body : undefined);
  const first = file?.events ? Object.values(file.events)[0] : undefined;
  const sample = body && sampleBody(body, () => "your key");
  const shown =
    first && sample
      ? JSON.parse(JSON.stringify(sample).replaceAll('"Order Completed"', JSON.stringify(first)))
      : sample;
  const host = hostOf(file?.request.url ?? draft?.url ?? "");
  return (
    <aside aria-label="Preview" className="min-w-0 rounded-xl bg-panel p-5 text-panel-foreground lg:sticky lg:top-6">
      <h2 className="text-lg font-semibold">What it gets when Ana buys</h2>
      <p className="mt-1 text-sm opacity-75">
        {host ? `Sent to ${host}, and nowhere else.` : "Give its address to see where this goes."}
      </p>
      <pre className="mt-4 max-h-[60dvh] overflow-auto text-[0.8125rem] leading-relaxed">
        <Json v={shown ?? {}} />
      </pre>
    </aside>
  );
}

// JSON with its names quiet and its values bright.
function Json({ v, indent = 0 }: { v: unknown; indent?: number }): ReactNode {
  const pad = "  ".repeat(indent + 1);
  if (v === null || typeof v !== "object") return <span className="text-blush">{JSON.stringify(v)}</span>;
  const list = Array.isArray(v);
  const rows = Object.entries(v);
  if (!rows.length) return list ? "[]" : "{}";
  return (
    <>
      {list ? "[" : "{"}
      {rows.map(([k, x], i) => (
        <span key={k}>
          {`\n${pad}`}
          {!list && <span className="opacity-70">{k}: </span>}
          <Json v={x} indent={indent + 1} />
          {i < rows.length - 1 && ","}
        </span>
      ))}
      {`\n${"  ".repeat(indent)}${list ? "]" : "}"}`}
    </>
  );
}
