import { useEffect, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { MousePointerClick, Plus, Trash2, TriangleAlert, X } from "lucide-react";
import { Confirm } from "@/components/confirm";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { PageHeader } from "@/app/shell";
import { call, get, type CodelessRule, type Extractor, type Source, type Trigger } from "@/lib/api";
import { can, Failed, showError, useDraft, useWorkspace } from "@/lib/workspace";

const TRIGGERS: Record<Trigger["on"], string> = {
  page: "A page is viewed",
  click: "An element is clicked",
  submit: "A form is sent",
  visible: "An element comes into view",
  dataLayer: "A dataLayer event is pushed",
};
const SOURCES: Record<Extractor["from"], string> = {
  text: "Text of an element",
  attribute: "An element's attribute",
  query: "A link parameter",
  url: "Part of the address",
  dataLayer: "A dataLayer value",
  constant: "A fixed value",
};
const PATH_OPS = { prefix: "starts with", equals: "is", contains: "contains" } as const;
const ID = /^[a-z][a-z0-9_-]{0,62}$/;

export function CodelessPage() {
  const { ws } = useWorkspace();
  const draft = useDraft();
  const edit = can(ws, "edit");
  const [adding, setAdding] = useState(false);
  if (draft.error) return <Failed error={draft.error} retry={() => draft.refetch()} />;
  if (!draft.data) return null;
  const { config, warnings } = draft.data;
  const planned = Object.keys(config.plan)
    .filter((k) => k !== "*")
    .sort();
  const ids = Object.keys(config.rules).sort();
  const change = (fn: (rules: Record<string, CodelessRule>) => void) =>
    draft.save.mutate((cfg) => {
      fn(cfg.rules);
      return cfg;
    });

  return (
    <>
      <PageHeader title="Codeless events" lede="Send events from your site without new code. Rules never read what visitors type.">
        {edit && (
          <Button onClick={() => setAdding(true)}>
            <Plus aria-hidden />
            New rule
          </Button>
        )}
      </PageHeader>
      <div className="grid gap-8">
        {edit && <FromTagger taken={ids} add={(id, rule) => change((rules) => void (rules[id] = rule))} />}
        {edit && <OnYourSite />}
        <section aria-labelledby="rules">
          <h2 id="rules" className="mb-3 text-lg font-semibold">
            Rules
          </h2>
          {ids.length === 0 ? (
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <MousePointerClick />
                </EmptyMedia>
                <EmptyTitle>No rules yet</EmptyTitle>
                <EmptyDescription>Pick something on your site, such as a button, or add a rule by hand.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="divide-y rounded-xl border bg-card" aria-label="Rules">
              {ids.map((id) => {
                const r = config.rules[id]!;
                const warning = warnings.find((w) => w.item === `rules.${id}`);
                return (
                  <li key={id} className="grid gap-2 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <h3 className="font-semibold">
                        {r.event} <span className="text-sm font-normal text-muted-foreground">{id}</span>
                      </h3>
                      <div className="flex items-center gap-1">
                        <label className="mr-2 flex items-center gap-2 text-sm text-muted-foreground">
                          <Switch checked={r.enabled} disabled={!edit} onCheckedChange={(on) => change((rules) => void (rules[id]!.enabled = on))} aria-label={`${id} is on`} />
                          {r.enabled ? "On" : "Off"}
                        </label>
                        {edit && (
                          <Confirm title={`Remove ${id}?`} description="It stops sending once the draft is published." action="Remove" onConfirm={() => change((rules) => void delete rules[id])}>
                            <Button variant="ghost" size="icon-sm" aria-label={`Remove ${id}`}>
                              <Trash2 aria-hidden />
                            </Button>
                          </Confirm>
                        )}
                      </div>
                    </div>
                    <p className="text-sm">{describe(r.trigger)}</p>
                    {Object.keys(r.properties).length > 0 && (
                      <ul className="grid gap-1 text-sm text-muted-foreground">
                        {Object.entries(r.properties).map(([k, x]) => (
                          <li key={k}>
                            <span className="font-medium text-foreground">{k}</span> from {source(x)}
                          </li>
                        ))}
                      </ul>
                    )}
                    {warning && (
                      <Alert className="mt-1 border-caution/40 bg-caution/8">
                        <TriangleAlert className="text-caution" />
                        <AlertDescription className="text-foreground">{warning.message}</AlertDescription>
                      </Alert>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
      {edit && (
        <Sheet open={adding} onOpenChange={setAdding}>
          <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
            <SheetHeader>
              <SheetTitle>New rule</SheetTitle>
              <SheetDescription>Sends one of your planned events, so the plan checks it like any other.</SheetDescription>
            </SheetHeader>
            <div className="px-4 pb-6">
              {planned.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Plan an event first in the{" "}
                  <Link to="../plan" relative="path" className="underline underline-offset-4">
                    tracking plan
                  </Link>
                  .
                </p>
              ) : (
                <NewRule
                  planned={planned}
                  taken={ids}
                  add={(id, rule) => {
                    change((rules) => void (rules[id] = rule));
                    setAdding(false);
                  }}
                />
              )}
            </div>
          </SheetContent>
        </Sheet>
      )}
    </>
  );
}

function describe(t: Trigger): string {
  const where = "url" in t && t.url ? ` on ${urlText(t.url)}` : "";
  switch (t.on) {
    case "page":
      return `When a visitor views ${urlText(t.url)}.`;
    case "click":
      return `When a visitor clicks ${t.selector}${where}.`;
    case "submit":
      return `When a visitor sends the form ${t.selector}${where}.${t.identify ? ` Its ${t.identify.field} field is sent as the visitor's ${t.identify.kind}, when the visitor allows it.` : ""}`;
    case "visible":
      return `When ${t.selector} comes into view${where}.`;
    case "dataLayer":
      return `When the site pushes ${t.event} to its dataLayer.`;
  }
}

function urlText(u: { path?: { op: keyof typeof PATH_OPS; value: string }; query?: { param: string; value?: string }; regex?: string }): string {
  const parts = [];
  if (u.path) parts.push(`pages whose path ${PATH_OPS[u.path.op]} ${u.path.value}`);
  if (u.query) parts.push(u.query.value === undefined ? `links with ${u.query.param}` : `links where ${u.query.param} is ${u.query.value}`);
  if (u.regex) parts.push(`addresses matching ${u.regex}`);
  return parts.join(" and ");
}

function source(x: Extractor): string {
  switch (x.from) {
    case "text":
      return `the text of ${x.selector ?? "the element"}${x.number ? ", as a number" : ""}`;
    case "attribute":
      return `${x.name} on ${x.selector ?? "the element"}${x.number ? ", as a number" : ""}`;
    case "query":
      return `the link parameter ${x.param}`;
    case "url":
      return `the address's ${x.part}`;
    case "dataLayer":
      return `dataLayer ${x.key}`;
    case "constant":
      return `the value ${String(x.value)}`;
  }
}

function NewRule({ planned, taken, add }: { planned: string[]; taken: string[]; add: (id: string, rule: CodelessRule) => void }) {
  const [id, setId] = useState("");
  const [event, setEvent] = useState(planned[0]!);
  const [on, setOn] = useState<Trigger["on"]>("click");
  const [selector, setSelector] = useState("");
  const [op, setOp] = useState<keyof typeof PATH_OPS>("prefix");
  const [value, setValue] = useState("");
  const [identify, setIdentify] = useState("");
  const [kind, setKind] = useState<"email" | "phone">("email");
  const [properties, setProperties] = useState<Record<string, Extractor>>({});
  const [problem, setProblem] = useState("");

  function trigger(): Trigger | string {
    if (on === "page") return value.trim() ? { on, url: { path: { op, value: value.trim() } } } : "Give the path to match, such as /products/.";
    if (on === "dataLayer") return value.trim() ? { on, event: value.trim() } : "Give the dataLayer event name, such as purchase.";
    if (!selector.trim()) return "Give a CSS selector, such as .add-to-cart.";
    if (on === "submit" && identify.trim()) return { on, selector: selector.trim(), identify: { field: identify.trim(), kind } };
    return { on, selector: selector.trim() } as Trigger;
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const name = id.trim();
    if (!ID.test(name)) return setProblem("Name the rule with lowercase letters, digits, - and _, such as add-to-cart.");
    if (taken.includes(name)) return setProblem(`${name} is already a rule.`);
    const t = trigger();
    if (typeof t === "string") return setProblem(t);
    add(name, { event, trigger: t, properties, enabled: true });
    setId("");
    setSelector("");
    setValue("");
    setIdentify("");
    setProperties({});
    setProblem("");
  }

  return (
    <form onSubmit={submit} aria-label="New rule" className="grid gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="rule-id">Rule name</FieldLabel>
          <Input id="rule-id" value={id} onChange={(e) => setId(e.target.value)} placeholder="add-to-cart" />
        </Field>
        <Field>
          <FieldLabel htmlFor="rule-event">Sends</FieldLabel>
          <Select value={event} onValueChange={setEvent}>
            <SelectTrigger id="rule-event">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {planned.map((p) => (
                <SelectItem key={p} value={p}>
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="rule-on">When</FieldLabel>
        <Select value={on} onValueChange={(v) => setOn(v as Trigger["on"])}>
          <SelectTrigger id="rule-on">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(TRIGGERS).map(([k, label]) => (
              <SelectItem key={k} value={k}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      {on === "page" ? (
        <div className="grid gap-2 sm:grid-cols-[10rem_1fr] sm:items-end">
          <Field>
            <FieldLabel htmlFor="rule-op">Path</FieldLabel>
            <Select value={op} onValueChange={(v) => setOp(v as typeof op)}>
              <SelectTrigger id="rule-op">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(PATH_OPS).map(([k, label]) => (
                  <SelectItem key={k} value={k}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Input aria-label="Path to match" value={value} onChange={(e) => setValue(e.target.value)} placeholder="/products/" />
        </div>
      ) : on === "dataLayer" ? (
        <Field>
          <FieldLabel htmlFor="rule-dl">dataLayer event name</FieldLabel>
          <Input id="rule-dl" value={value} onChange={(e) => setValue(e.target.value)} placeholder="purchase" />
        </Field>
      ) : (
        <Field>
          <FieldLabel htmlFor="rule-selector">{on === "submit" ? "The form, as a CSS selector" : "The element, as a CSS selector"}</FieldLabel>
          <Input id="rule-selector" value={selector} onChange={(e) => setSelector(e.target.value)} placeholder={on === "submit" ? "#signup" : ".add-to-cart"} className="font-mono" />
          <FieldDescription>Pick on your site fills this in for you.</FieldDescription>
        </Field>
      )}
      {on === "submit" && (
        <Field>
          <FieldLabel htmlFor="rule-identify">Field to link the visitor by (optional)</FieldLabel>
          <div className="flex gap-2">
            <Input id="rule-identify" value={identify} onChange={(e) => setIdentify(e.target.value)} placeholder="email" className="font-mono" />
            <Select value={kind} onValueChange={(v) => setKind(v as typeof kind)}>
              <SelectTrigger aria-label="The field holds" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="email">An email</SelectItem>
                <SelectItem value="phone">A phone number</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <FieldDescription>An email or phone field, read only when the form is sent and the visitor allows it. No other field is read.</FieldDescription>
        </Field>
      )}
      <Properties properties={properties} set={setProperties} />
      {problem && <FieldError>{problem}</FieldError>}
      <div>
        <Button type="submit">Add rule</Button>
      </div>
    </form>
  );
}

function Properties({ properties, set }: { properties: Record<string, Extractor>; set: (p: Record<string, Extractor>) => void }) {
  const [name, setName] = useState("");
  const [from, setFrom] = useState<Extractor["from"]>("text");
  const [arg, setArg] = useState("");
  const [number, setNumber] = useState(false);
  const [problem, setProblem] = useState("");

  function extractor(): Extractor | string {
    const a = arg.trim();
    switch (from) {
      case "text":
        return { from, ...(a && { selector: a }), ...(number && { number }) };
      case "attribute":
        return a ? { from, name: a, ...(number && { number }) } : "Name the attribute, such as data-sku.";
      case "query":
        return a ? { from, param: a } : "Name the link parameter, such as utm_campaign.";
      case "url":
        return { from, part: a === "host" || a === "href" || a === "hash" ? a : "path" };
      case "dataLayer":
        return a ? { from, key: a } : "Name the dataLayer key, such as ecommerce.value.";
      case "constant":
        return a ? { from, value: number && Number.isFinite(Number(a)) ? Number(a) : a } : "Give the value.";
    }
  }
  function addProperty() {
    const n = name.trim();
    if (!/^[\w$-]{1,100}$/.test(n)) return setProblem("Name the property as your plan does, such as sku.");
    const x = extractor();
    if (typeof x === "string") return setProblem(x);
    set({ ...properties, [n]: x });
    setName("");
    setArg("");
    setProblem("");
  }
  const arg_ = {
    text: { label: "Element", placeholder: "span.price", hint: "A CSS selector. Leave empty for the element the rule saw." },
    attribute: { label: "Attribute", placeholder: "data-sku" },
    query: { label: "Parameter", placeholder: "utm_campaign" },
    url: { label: "Part of the address", placeholder: "path, host, href or hash" },
    dataLayer: { label: "Key", placeholder: "ecommerce.value" },
    constant: { label: "Value", placeholder: "web" },
  }[from] as { label: string; placeholder: string; hint?: string };
  const list = Object.entries(properties);

  return (
    <section aria-labelledby="props" className="grid gap-3">
      <div>
        <h3 id="props" className="text-sm font-medium">
          Properties
        </h3>
        <p className="text-sm text-muted-foreground">Read from the page and sent with the event.</p>
      </div>
      {list.length > 0 && (
        <ul className="divide-y rounded-lg border bg-card text-sm" aria-label="Properties to read">
          {list.map(([k, x]) => (
            <li key={k} className="flex items-center gap-2 py-1.5 pr-1.5 pl-3">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{k}</span> <span className="text-muted-foreground">from {source(x)}</span>
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove ${k}`}
                onClick={() => {
                  const { [k]: _, ...rest } = properties;
                  set(rest);
                }}
              >
                <X aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-4 rounded-lg border border-dashed p-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="prop-name">Property name</FieldLabel>
            <Input id="prop-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="sku" />
          </Field>
          <Field>
            <FieldLabel htmlFor="prop-from">Read from</FieldLabel>
            <Select value={from} onValueChange={(v) => setFrom(v as Extractor["from"])}>
              <SelectTrigger id="prop-from" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(SOURCES).map(([k, label]) => (
                  <SelectItem key={k} value={k}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        <Field>
          <FieldLabel htmlFor="prop-arg">{arg_.label}</FieldLabel>
          <Input id="prop-arg" placeholder={arg_.placeholder} value={arg} onChange={(e) => setArg(e.target.value)} />
          {arg_.hint && <FieldDescription>{arg_.hint}</FieldDescription>}
        </Field>
        {problem && <FieldError>{problem}</FieldError>}
        <div className="flex flex-wrap items-center justify-between gap-3">
          {from === "text" || from === "attribute" || from === "constant" ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={number} onCheckedChange={(on) => setNumber(on === true)} /> Send as a number
            </label>
          ) : (
            <span />
          )}
          <Button type="button" variant="outline" size="sm" onClick={addProperty}>
            <Plus aria-hidden />
            Add property
          </Button>
        </div>
      </div>
    </section>
  );
}

// B163, B167: test on URL and the tagger open the site in a new tab with a link that works once,
// for 10 minutes. The tab is opened at the click, so browsers allow it, and pointed at the link once made.
function OnYourSite() {
  const { path } = useWorkspace();
  const sources = useQuery({ queryKey: ["sources", path], queryFn: () => get<{ sources: Source[] }>(`${path}/sources`).then((r) => r.sources) });
  const origins = (sources.data ?? []).filter((s) => s.type === "browser").flatMap((s) => s.origins);
  const [url, setUrl] = useState("");
  const page = url || (origins[0] ? `${origins[0]}/` : "");

  async function open(mode: "test" | "tag") {
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    try {
      const r = await call<{ url: string }>("POST", `${path}/tagger`, { mode, url: page });
      if (tab) tab.location.href = r.url;
      else window.location.assign(r.url);
    } catch (e) {
      tab?.close();
      showError(e);
    }
  }

  return (
    <section aria-labelledby="on-your-site" className="rounded-xl border bg-card p-5">
      <h2 id="on-your-site" className="text-lg font-semibold">
        On your site
      </h2>
      <p className="mt-0.5 text-sm text-muted-foreground">Click a button or link to track it, or see what your rules would send. Nothing is sent from that tab.</p>
      {origins.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">
          Add your site&apos;s address to a website source first, in{" "}
          <Link to="../settings?tab=sources" relative="path" className="underline underline-offset-4">
            Settings
          </Link>
          .
        </p>
      ) : (
        <Field className="mt-4">
          <FieldLabel htmlFor="site-page">Page on your site</FieldLabel>
          <div className="flex flex-wrap gap-2">
            <Input id="site-page" value={page} onChange={(e) => setUrl(e.target.value)} className="min-w-0 flex-1 basis-64" />
            <Button type="button" onClick={() => void open("tag")}>
              <MousePointerClick aria-hidden />
              Pick on your site
            </Button>
            <Button type="button" variant="outline" onClick={() => void open("test")}>
              Try your rules there
            </Button>
          </div>
          <FieldDescription>Opens in a new tab. The link works once, for 10 minutes.</FieldDescription>
        </Field>
      )}
    </section>
  );
}

type Handed = { id: string; rule: CodelessRule };

function decode(hash: string): Handed | null {
  const m = /^#rule=([\w-]+)$/.exec(hash);
  if (!m) return null;
  try {
    const bin = atob(m[1]!.replace(/-/g, "+").replace(/_/g, "/"));
    const x = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))) as Handed;
    return typeof x.id === "string" && typeof x.rule?.event === "string" && typeof x.rule.trigger?.on === "string" ? { id: x.id, rule: { ...x.rule, properties: x.rule.properties ?? {}, enabled: true } } : null;
  } catch {
    return null;
  }
}

// B167: a rule the tagger made, handed over in this page's fragment. It joins the draft only when
// the signed-in editor adds it here.
function FromTagger({ taken, add }: { taken: string[]; add: (id: string, rule: CodelessRule) => void }) {
  const [handed, setHanded] = useState<Handed | null>(null);
  const [id, setId] = useState("");
  // Read once, then taken out of the address.
  useEffect(() => {
    const take = () => {
      const h = decode(window.location.hash);
      if (!h) return;
      setHanded(h);
      setId(h.id);
      history.replaceState(history.state, "", window.location.pathname + window.location.search);
    };
    take();
    addEventListener("hashchange", take);
    return () => removeEventListener("hashchange", take);
  }, []);
  if (!handed) return null;
  const problem = !ID.test(id) ? "Name the rule with lowercase letters, digits, - and _." : taken.includes(id) ? `${id} is already a rule. Give this one another name.` : "";
  return (
    <section aria-label="From your site" className="rounded-xl border-2 border-draft/50 bg-card p-5">
      <h2 className="text-lg font-semibold">From your site</h2>
      <p className="mt-1">
        Sends <strong>{handed.rule.event}</strong>. {describe(handed.rule.trigger)}
      </p>
      {Object.keys(handed.rule.properties).length > 0 && (
        <ul className="mt-2 grid gap-1 text-sm text-muted-foreground">
          {Object.entries(handed.rule.properties).map(([k, x]) => (
            <li key={k}>
              <span className="font-medium text-foreground">{k}</span> from {source(x)}
            </li>
          ))}
        </ul>
      )}
      <Field className="mt-4 max-w-sm" data-invalid={problem ? true : undefined}>
        <FieldLabel htmlFor="handed-id">Rule name</FieldLabel>
        <Input id="handed-id" value={id} onChange={(e) => setId(e.target.value)} aria-invalid={!!problem} />
        {problem && <FieldError>{problem}</FieldError>}
      </Field>
      <div className="mt-4 flex gap-2">
        <Button
          type="button"
          disabled={!!problem}
          onClick={() => {
            add(id, handed.rule);
            setHanded(null);
          }}
        >
          Add to draft
        </Button>
        <Button type="button" variant="ghost" onClick={() => setHanded(null)}>
          Discard
        </Button>
      </div>
    </section>
  );
}
