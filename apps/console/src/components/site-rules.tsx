import { useState, type FormEvent } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { hostOf } from "@olanva/insights/channels";
import { Reveal } from "@/components/reveal";
import { call, type CodelessRule, type Extractor, type Trigger } from "@/lib/api";
import { showError } from "@/lib/workspace";
import { SiteChoice, useSites } from "@/components/site-choice";

const TRIGGERS: Record<Trigger["on"], string> = {
  page: "A page opens",
  click: "They click it",
  submit: "They send the form",
  visible: "They see it",
  dataLayer: "Google Tag Manager sends it",
};
const SOURCES: Record<Extractor["from"], string> = {
  text: "Text on the page",
  attribute: "An attribute in the page's code",
  query: "A tag in the link",
  url: "Part of the address",
  dataLayer: "Google Tag Manager's dataLayer",
  constant: "Always the same",
};
const PATH_OPS = { prefix: "starts with", equals: "is", contains: "contains" } as const;

// What a rule waits for, in a sentence. name is what the person picked, such as Add to cart.
export function describe(t: Trigger, name?: string): string {
  const it = name ? `“${name}”` : "";
  const where = "url" in t && t.url ? ` on ${urlText(t.url)}` : "";
  switch (t.on) {
    case "page":
      return `When someone opens ${urlText(t.url)}`;
    case "click":
      return `When someone clicks ${it || t.selector}${where}`;
    case "submit":
      return `When someone sends ${it || `the form ${t.selector}`}${where}${t.identify ? `. Its ${t.identify.field} field tells you their ${t.identify.kind}, when they allow it` : ""}`;
    case "visible":
      return `When someone sees ${it || t.selector}${where}`;
    case "dataLayer":
      return `When Google Tag Manager's dataLayer gets ${t.event}`;
  }
}

function urlText(u: {
  host?: string;
  path?: { op: keyof typeof PATH_OPS; value: string };
  query?: { param: string; value?: string };
  regex?: string;
}): string {
  const parts = [];
  if (u.path)
    parts.push(
      u.path.op === "equals"
        ? `the page ${u.path.value}`
        : `a page whose address ${PATH_OPS[u.path.op]} ${u.path.value}`,
    );
  if (u.query)
    parts.push(
      u.query.value === undefined ? `links with ${u.query.param}` : `links where ${u.query.param} is ${u.query.value}`,
    );
  if (u.regex) parts.push(`addresses matching ${u.regex}`);
  return [parts.join(" and ") || (u.host ? "any page" : ""), u.host].filter(Boolean).join(" on ");
}

export function source(x: Extractor): string {
  switch (x.from) {
    case "text":
      return `the text of ${x.selector ?? "what they clicked"}${x.number ? ", as a number" : ""}`;
    case "attribute":
      return `${x.name} on ${x.selector ?? "what they clicked"}${x.number ? ", as a number" : ""}`;
    case "query":
      return `${x.param} in the link`;
    case "url":
      return `the page's ${x.part}`;
    case "dataLayer":
      return `${x.key} in the dataLayer`;
    case "constant":
      return `always ${String(x.value)}`;
  }
}

// The same trigger, counted on one site alone.
export function onSite(t: Trigger, host: string): Trigger {
  return host && t.on !== "dataLayer" ? { ...t, url: { ...t.url, host } } : t;
}

export type Kind = "page" | "dataLayer" | "element";

// A rule written here: a page that opens, a tag manager event, or by hand for an element.
export function RuleForm({
  event,
  kind,
  busy,
  add,
}: {
  event: string;
  kind: Kind;
  busy: boolean;
  add: (name: string, rule: CodelessRule) => void;
}) {
  const [on, setOn] = useState<Trigger["on"]>(kind === "element" ? "click" : kind);
  const [name, setName] = useState("");
  const [selector, setSelector] = useState("");
  const [op, setOp] = useState<keyof typeof PATH_OPS>("contains");
  const [value, setValue] = useState("");
  const [chosen, setSite] = useState<string>();
  // A pasted address says which site by itself.
  const typed = useSites().find((s) => s === hostOf(value));
  const site = chosen ?? typed ?? "";
  const host = site ? { host: site } : {};
  const [identify, setIdentify] = useState("");
  const [contact, setContact] = useState<"email" | "phone">("email");
  const [properties, setProperties] = useState<Record<string, Extractor>>({});
  const [problem, setProblem] = useState("");

  function trigger(): Trigger | string {
    const v = value.trim();
    if (on === "page")
      return v
        ? { on, url: { ...host, path: { op, value: v.replace(/^https?:\/\/[^/]+(?=\/)/, "") } } }
        : "Say which page, such as /thank-you.";
    if (on === "dataLayer")
      return v ? { on, event: v } : "Give the name it has in Google Tag Manager, such as purchase.";
    if (!selector.trim()) return "Give a CSS selector, such as .add-to-cart.";
    if (on === "submit" && identify.trim())
      return {
        on,
        selector: selector.trim(),
        ...(site && { url: host }),
        identify: { field: identify.trim(), kind: contact },
      };
    return { on, selector: selector.trim(), ...(site && { url: host }) } as Trigger;
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    const t = trigger();
    if (typeof t === "string") return setProblem(t);
    add(name.trim() || (on === "page" || on === "dataLayer" ? `${event} ${value}` : event), {
      event,
      trigger: t,
      properties,
      enabled: true,
    });
  }

  return (
    <form onSubmit={submit} aria-label="How to catch it" className="grid gap-5">
      {kind === "page" ? (
        <Field>
          <FieldLabel htmlFor="rule-value">Which page?</FieldLabel>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted-foreground">Its address</span>
            <Select value={op} onValueChange={(v) => setOp(v as typeof op)}>
              <SelectTrigger aria-label="How the address matches" className="w-32">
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
            <Input
              id="rule-value"
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="/thank-you"
              className="min-w-0 flex-1 basis-48"
            />
          </div>
          <FieldDescription>The part after your site&apos;s name, as in shop.example/thank-you.</FieldDescription>
        </Field>
      ) : kind === "dataLayer" ? (
        <Field>
          <FieldLabel htmlFor="rule-value">What is it called in Google Tag Manager?</FieldLabel>
          <Input
            id="rule-value"
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="purchase"
          />
          <FieldDescription>The event name your site pushes to its dataLayer.</FieldDescription>
        </Field>
      ) : (
        <>
          <Field>
            <FieldLabel htmlFor="rule-name">What do you call it?</FieldLabel>
            <Input
              id="rule-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Add to cart button"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="rule-on">Count it when</FieldLabel>
            <Select value={on} onValueChange={(v) => setOn(v as Trigger["on"])}>
              <SelectTrigger id="rule-on">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(["click", "submit", "visible"] as const).map((k) => (
                  <SelectItem key={k} value={k}>
                    {TRIGGERS[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="rule-selector">CSS selector</FieldLabel>
            <Input
              id="rule-selector"
              value={selector}
              onChange={(e) => setSelector(e.target.value)}
              placeholder={on === "submit" ? "#signup" : ".add-to-cart"}
              className="font-mono"
            />
          </Field>
          {on === "submit" && (
            <Field>
              <FieldLabel htmlFor="rule-identify">Field that says who they are (optional)</FieldLabel>
              <div className="flex gap-2">
                <Input
                  id="rule-identify"
                  value={identify}
                  onChange={(e) => setIdentify(e.target.value)}
                  placeholder="email"
                  className="font-mono"
                />
                <Select value={contact} onValueChange={(v) => setContact(v as typeof contact)}>
                  <SelectTrigger aria-label="The field holds" className="w-40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="email">An email</SelectItem>
                    <SelectItem value="phone">A phone number</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <FieldDescription>
                Read only when they send the form and allow it. No other field is ever read.
              </FieldDescription>
            </Field>
          )}
        </>
      )}
      {kind !== "dataLayer" && <SiteChoice value={site} onChange={setSite} />}
      <Reveal label="Send details with it, such as a price">
        <div className="mt-3">
          <Properties properties={properties} set={setProperties} />
        </div>
      </Reveal>
      {problem && <FieldError>{problem}</FieldError>}
      <Button type="submit" disabled={busy} className="justify-self-end">
        Add it
      </Button>
    </form>
  );
}

function Properties({
  properties,
  set,
}: {
  properties: Record<string, Extractor>;
  set: (p: Record<string, Extractor>) => void;
}) {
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
        return a ? { from, param: a } : "Name the tag, such as utm_campaign.";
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
    if (!/^[\w$-]{1,100}$/.test(n)) return setProblem("Name the detail with letters, digits and _, such as price.");
    const x = extractor();
    if (typeof x === "string") return setProblem(x);
    set({ ...properties, [n]: x });
    setName("");
    setArg("");
    setProblem("");
  }
  const arg_ = {
    text: {
      label: "Where on the page",
      placeholder: "span.price",
      hint: "A CSS selector. Leave it empty for the text of what they clicked.",
    },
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
          Details to send with it
        </h3>
        <p className="text-sm text-muted-foreground">Such as the price or the product's name. Optional.</p>
      </div>
      {list.length > 0 && (
        <ul className="divide-y rounded-lg border bg-card text-sm" aria-label="Details to send">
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
            <FieldLabel htmlFor="prop-name">Detail</FieldLabel>
            <Input id="prop-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="price" />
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
            Add detail
          </Button>
        </div>
      </div>
    </section>
  );
}

// B163, B167: the site opens in a new tab with a link that works once, for 10 minutes. The tab is
// opened at the click, so browsers allow it, and pointed at the link once made. before is what
// has to be saved first.
export async function openSite(
  path: string,
  ask: { mode: "test" | "tag"; url: string; event?: string },
  before?: () => Promise<unknown>,
): Promise<boolean> {
  const tab = window.open("about:blank", "_blank");
  if (tab) tab.opener = null;
  try {
    await before?.();
    const r = await call<{ url: string }>("POST", `${path}/tagger`, ask);
    if (tab) tab.location.href = r.url;
    else window.location.assign(r.url);
    return true;
  } catch (e) {
    tab?.close();
    showError(e);
    return false;
  }
}

export type Handed = { id: string; rule: CodelessRule };

export function decode(hash: string): Handed | null {
  const m = /^#rule=([\w-]+)$/.exec(hash);
  if (!m) return null;
  try {
    const bin = atob(m[1]!.replace(/-/g, "+").replace(/_/g, "/"));
    const x = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))) as Handed;
    return typeof x.id === "string" && typeof x.rule?.event === "string" && typeof x.rule.trigger?.on === "string"
      ? { id: x.id, rule: { ...x.rule, properties: x.rule.properties ?? {}, enabled: true } }
      : null;
  } catch {
    return null;
  }
}
