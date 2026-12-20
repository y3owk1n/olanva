import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Trash2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { PageHeader } from "@/app/shell";
import type { CodelessRule, Extractor, Trigger } from "@/lib/api";
import { can, Failed, useDraft, useWorkspace } from "@/lib/workspace";
import { Section } from "./settings";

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
      <PageHeader
        title="Codeless events"
        lede="Events your site sends without new code: what to watch for on the page, and what to read from it. Rules never read what visitors type. They reach your site when the draft is published."
      />
      <div className="grid gap-14">
        <Section id="rules" title="Rules">
          {ids.length === 0 ? (
            <p className="text-muted-foreground">No rules yet.</p>
          ) : (
            <ul className="grid max-w-3xl gap-4" aria-label="Rules">
              {ids.map((id) => {
                const r = config.rules[id]!;
                const warning = warnings.find((w) => w.item === `rules.${id}`);
                return (
                  <li key={id} className="rounded-md border px-5 py-4">
                    <div className="flex flex-wrap items-baseline justify-between gap-3">
                      <h3 className="text-lg font-semibold">
                        {r.event} <span className="font-mono text-sm font-normal text-muted-foreground">{id}</span>
                      </h3>
                      <div className="flex items-center gap-3">
                        <label className="flex items-center gap-2 text-sm">
                          <Switch checked={r.enabled} disabled={!edit} onCheckedChange={(on) => change((rules) => void (rules[id]!.enabled = on))} aria-label={`${id} is on`} />
                          On
                        </label>
                        {edit && (
                          <Button variant="ghost" size="sm" aria-label={`Remove ${id}`} onClick={() => change((rules) => void delete rules[id])}>
                            <Trash2 aria-hidden />
                          </Button>
                        )}
                      </div>
                    </div>
                    <p className="mt-1">{describe(r.trigger)}</p>
                    {Object.keys(r.properties).length > 0 && (
                      <ul className="mt-2 grid gap-1 text-sm text-muted-foreground">
                        {Object.entries(r.properties).map(([k, x]) => (
                          <li key={k}>
                            <span className="font-mono text-foreground">{k}</span> from {source(x)}
                          </li>
                        ))}
                      </ul>
                    )}
                    {warning && (
                      <p role="alert" className="mt-3 flex gap-2 rounded-md border border-caution/40 bg-caution/8 px-3 py-2 text-sm">
                        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-caution" aria-hidden />
                        {warning.message}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
        {edit && (
          <Section id="new-rule" title="New rule" lede="A rule sends one of your planned events, so the tracking plan checks it like any other.">
            {planned.length === 0 ? (
              <p className="text-muted-foreground">
                Plan an event first in the{" "}
                <Link to="../plan" relative="path" className="underline underline-offset-4">
                  tracking plan
                </Link>
                .
              </p>
            ) : (
              <NewRule planned={planned} taken={ids} add={(id, rule) => change((rules) => void (rules[id] = rule))} />
            )}
          </Section>
        )}
      </div>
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
    <form onSubmit={submit} aria-label="New rule" className="grid max-w-2xl gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor="rule-id">Rule name</Label>
          <Input id="rule-id" value={id} onChange={(e) => setId(e.target.value)} placeholder="add-to-cart" />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="rule-event">Sends</Label>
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
        </div>
      </div>
      <div className="grid gap-2">
        <Label htmlFor="rule-on">When</Label>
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
      </div>
      {on === "page" ? (
        <div className="grid gap-2 sm:grid-cols-[10rem_1fr] sm:items-end">
          <div className="grid gap-2">
            <Label htmlFor="rule-op">Path</Label>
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
          </div>
          <Input aria-label="Path to match" value={value} onChange={(e) => setValue(e.target.value)} placeholder="/products/" />
        </div>
      ) : on === "dataLayer" ? (
        <div className="grid gap-2">
          <Label htmlFor="rule-dl">dataLayer event name</Label>
          <Input id="rule-dl" value={value} onChange={(e) => setValue(e.target.value)} placeholder="purchase" />
        </div>
      ) : (
        <div className="grid gap-2">
          <Label htmlFor="rule-selector">{on === "submit" ? "The form, as a CSS selector" : "The element, as a CSS selector"}</Label>
          <Input id="rule-selector" value={selector} onChange={(e) => setSelector(e.target.value)} placeholder={on === "submit" ? "#signup" : ".add-to-cart"} className="font-mono" />
          <p className="text-sm text-muted-foreground">The visual tagger picks this for you on your site.</p>
        </div>
      )}
      {on === "submit" && (
        <div className="grid gap-2">
          <Label htmlFor="rule-identify">Email or phone field to link the visitor (optional)</Label>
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
          <p className="text-sm text-muted-foreground">The field's name. Read only when the form is sent, and only when the visitor allows the visitor id. No other field is ever read.</p>
        </div>
      )}
      <Properties properties={properties} set={setProperties} />
      <p className="text-sm text-fault" role={problem ? "alert" : undefined}>
        {problem}
      </p>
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
  const argLabel = { text: "Element, as a CSS selector (empty for the one the rule saw)", attribute: "Attribute", query: "Parameter", url: "Part (path, host, href or hash)", dataLayer: "Key", constant: "Value" }[from];

  return (
    <fieldset className="grid gap-3">
      <legend className="mb-1 font-medium">Properties</legend>
      {Object.keys(properties).length > 0 && (
        <ul className="grid gap-1 text-sm" aria-label="Properties to read">
          {Object.entries(properties).map(([k, x]) => (
            <li key={k} className="flex items-center gap-2">
              <span className="font-mono">{k}</span> from {source(x)}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Remove ${k}`}
                onClick={() => {
                  const { [k]: _, ...rest } = properties;
                  set(rest);
                }}
              >
                <Trash2 aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-2 sm:grid-cols-[9rem_12rem_1fr] sm:items-start">
        <Input aria-label="Property name" value={name} onChange={(e) => setName(e.target.value)} placeholder="sku" />
        <Select value={from} onValueChange={(v) => setFrom(v as Extractor["from"])}>
          <SelectTrigger aria-label="Read from">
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
        <Input aria-label={argLabel} placeholder={argLabel} value={arg} onChange={(e) => setArg(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-4">
        {(from === "text" || from === "attribute" || from === "constant") && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={number} onCheckedChange={(on) => setNumber(on === true)} /> As a number
          </label>
        )}
        <Button type="button" variant="outline" onClick={addProperty}>
          Add property
        </Button>
      </div>
      <p className="text-sm text-fault" role={problem ? "alert" : undefined}>
        {problem}
      </p>
    </fieldset>
  );
}
