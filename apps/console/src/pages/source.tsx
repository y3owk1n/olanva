import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_CONSENT, type ConsentItem } from "@olanva/consent";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { ArrowLeft, Check, ChevronsUpDown, Circle, KeyRound, RefreshCw, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { Reveal } from "@/components/reveal";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { CodeLink } from "@/components/code-link";
import { Confirm } from "@/components/confirm";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/app/shell";
import {
  call,
  get,
  shortName,
  type Connector,
  type JsonSchema,
  type Removal,
  type Source,
  type SourceHealth,
} from "@/lib/api";
import { EventPicker } from "@/components/event-picker";
import { DayCounts } from "@/lib/day-counts";
import { NotCounted } from "@/components/not-counted";
import { ago, count, sourceName, plural } from "@/lib/format";
import { money } from "@/lib/insights";
import { cn } from "@/lib/utils";
import { TOOLS } from "./consent";
import { SendToEngineer } from "./home";
import { Activity, SourceLogo, useSources } from "./sources";
import { can, Failed, showError, useDraft, useWorkspace } from "@/lib/workspace";
import { TextField } from "@/components/text-field";

export const NAME = /^[a-z][a-z0-9_-]{0,62}$/;
// signingSecret reads as "Signing secret".
const words = (key: string) =>
  key
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (c) => c.toUpperCase())
    .replace(/ (.)/g, (m) => m.toLowerCase())
    .replace(/^Api\b/, "API");

export const useConnectors = () =>
  useQuery({
    queryKey: ["source-catalogue"],
    queryFn: () => get<{ connectors: Connector[] }>("/api/v1/source-catalogue").then((r) => r.connectors),
  });

// A connector's settings from its JSON Schema: text, a choice, a yes or no, or "key: value" lines.
function readSettings(schema: JsonSchema, f: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(schema.properties ?? {})) {
    if (p.type === "boolean") out[k] = f.get(k) === "on";
    else if (p.type === "object") {
      out[k] = Object.fromEntries(
        String(f.get(k) ?? "")
          .split("\n")
          .map((l) => l.split(/:(.*)/s).map((x) => x.trim()))
          .filter(([a, b]) => a && b),
      );
    } else {
      const v = String(f.get(k) ?? "").trim();
      if (v) out[k] = v;
    }
  }
  return out;
}

function SettingFields({ schema, current = {} }: { schema: JsonSchema; current?: Record<string, unknown> }) {
  const required = new Set(schema.required ?? []);
  return (
    <>
      {Object.entries(schema.properties ?? {}).map(([k, p]) => {
        const label = p.title ?? words(k);
        const value = current[k] ?? p.default;
        if (p.pick === "event")
          return (
            <EventField
              key={k}
              label={label}
              name={k}
              initial={String(value ?? "")}
              {...(p.description ? { hint: p.description } : {})}
            />
          );
        if (p.pick === "colour")
          return (
            <Field key={k}>
              <FieldLabel htmlFor={`s-${k}`}>{label}</FieldLabel>
              <Input
                id={`s-${k}`}
                name={k}
                type="color"
                defaultValue={String(value ?? "#000000")}
                className="w-20! cursor-pointer p-1"
              />
              {p.description && <FieldDescription>{p.description}</FieldDescription>}
            </Field>
          );
        if (p.lines)
          return (
            <Field key={k}>
              <FieldLabel htmlFor={`s-${k}`}>{label}</FieldLabel>
              <Textarea id={`s-${k}`} name={k} rows={6} defaultValue={String(value ?? "")} />
              {p.description && <FieldDescription>{p.description}</FieldDescription>}
            </Field>
          );
        if (p.type === "boolean")
          return (
            <Field key={k} orientation="horizontal">
              <Checkbox id={`s-${k}`} name={k} defaultChecked={value === true} />
              <FieldLabel htmlFor={`s-${k}`} className="font-normal">
                {label}
              </FieldLabel>
            </Field>
          );
        if (p.enum)
          return (
            <Field key={k}>
              <FieldLabel htmlFor={`s-${k}`}>{label}</FieldLabel>
              <Select name={k} defaultValue={String(value ?? p.enum[0] ?? "")}>
                <SelectTrigger id={`s-${k}`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {p.enum.map((o) => (
                    <SelectItem key={String(o)} value={String(o)}>
                      {String(o)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {p.description && <FieldDescription>{p.description}</FieldDescription>}
            </Field>
          );
        if (p.type === "object")
          return (
            <Field key={k}>
              <FieldLabel htmlFor={`s-${k}`}>{label}</FieldLabel>
              <Textarea
                id={`s-${k}`}
                name={k}
                rows={2}
                className="font-mono text-[13px]"
                defaultValue={Object.entries((value as Record<string, string>) ?? {})
                  .map(([a, b]) => `${a}: ${b}`)
                  .join("\n")}
              />
              {p.description && <FieldDescription>{p.description}</FieldDescription>}
            </Field>
          );
        return (
          <TextField
            key={k}
            label={label}
            name={k}
            required={required.has(k)}
            defaultValue={value === undefined ? "" : String(value)}
            {...(p.description ? { hint: p.description } : {})}
          />
        );
      })}
    </>
  );
}

// An event is picked, never typed. The hidden field is what the form reads.
function EventField({ label, name, initial, hint }: { label: string; name: string; initial: string; hint?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <input type="hidden" name={name} value={value} />
      <EventPicker value={value} onChange={setValue} label={label} className="w-full" />
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  );
}

// D27: an app that sends its own records, with its secret saved in a new connection (D32).
export function AppForm({ module, onBack, onDone }: { module: Connector; onBack: () => void; onDone: () => void }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const taken = new Set((useSources().data ?? []).map((s) => s.name));
  const own = shortName(module.name);
  const free = [own, ...Array.from({ length: 50 }, (_, i) => `${own}-${i + 2}`)].find((n) => !taken.has(n)) ?? own;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const name = String(f.get("__name") ?? "").trim();
    if (!NAME.test(name))
      return showError(new Error("A name is lowercase letters, digits, - and _, starting with a letter"));
    const secrets = Object.fromEntries(module.secrets.map((k) => [k, String(f.get(`__secret_${k}`) ?? "").trim()]));
    const connection = `${name}-${Date.now().toString(36)}`;
    setBusy(true);
    try {
      if (module.secrets.length)
        await call("PUT", `${path}/connections/${connection}`, { module: module.name, secrets });
      const r = await call<{ source: { id: string } }>("POST", `${path}/sources`, {
        name,
        type: "connector",
        module: module.name,
        ...(module.secrets.length > 0 && { connection }),
        settings: readSettings(module.settings, f),
      });
      await qc.invalidateQueries({ queryKey: ["sources", path] });
      onDone();
      void navigate(`../sources/${r.source.id}`, { relative: "path" });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-5">
      <DialogHeader>
        <DialogTitle>
          {module.name === "any-webhook" || module.name === "signed-webhook"
            ? "Connect an app by webhook"
            : `Connect ${module.title}`}
        </DialogTitle>
        <DialogDescription>
          {module.kind === "costs"
            ? "What each campaign costs, next to what it brought. Olanva only reads, and changes nothing there."
            : module.kind === "page"
              ? "Your Olanva tag does this by itself on every page. There is nothing else to add."
              : "Its records arrive as events, like any other source."}
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        {module.guide.length > 0 && (
          <ol
            aria-label={`Where to find ${module.title}'s settings`}
            className="grid gap-2 rounded-lg border bg-muted/50 p-3 text-sm"
          >
            {module.guide.map((g, i) => (
              <li key={g} className="flex gap-2.5">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-background text-xs font-medium tabular-nums ring-1 ring-border">
                  {i + 1}
                </span>
                {g}
              </li>
            ))}
          </ol>
        )}
        <TextField
          key={free}
          label="Name"
          name="__name"
          required
          defaultValue={free}
          hint={
            free === own
              ? "Lowercase, as it shows in your lists."
              : `You have a ${module.title} already, so give this one a name you'll know it by.`
          }
        />
        {module.secrets.map((k) => (
          <TextField
            key={k}
            label={words(k)}
            name={`__secret_${k}`}
            type="password"
            required
            hint="Stored sealed. Only its last four characters are shown again."
          />
        ))}
        <SettingFields schema={module.settings} />
      </FieldGroup>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button type="submit" disabled={busy}>
          Connect
        </Button>
      </DialogFooter>
    </form>
  );
}

// B189, B224: a source's page. A website's is its setup, with a check of the site.
export function SourcePage() {
  const { path } = useWorkspace();
  const { id } = useParams();
  // A website that never sent is polled fast, so its first visit ticks in seconds.
  const sources = useQuery({
    queryKey: ["sources", path],
    queryFn: () => get<{ sources: Source[] }>(`${path}/sources`).then((r) => r.sources),
    refetchInterval: (q) => {
      const s = q.state.data?.find((x) => x.id === id);
      return s?.type === "browser" && !s.everSent ? 5_000 : 30_000;
    },
  });
  const connectors = useConnectors();
  const source = sources.data?.find((s) => s.id === id);
  const module = connectors.data?.find((c) => c.name === source?.module);
  if (sources.error) return <Failed error={sources.error} retry={() => sources.refetch()} />;
  if (!sources.data) return null;
  if (!source) return <p className="text-muted-foreground">No such source.</p>;
  const lede =
    source.type === "browser"
      ? `Your website, ${source.origins.map((o) => o.replace(/^https?:\/\//, "")).join(", ")}`
      : source.type === "server"
        ? "Your server"
        : module &&
          (module.kind === "pull"
            ? `${module.title}, read every five minutes`
            : module.kind === "costs"
              ? `${module.title}, read every hour`
              : module.kind === "page"
                ? `${module.title.replace(/\?$/, "")}, on your website`
                : `${module.title}, sending to its own address`);
  return (
    <>
      <Link
        to="../../sources"
        relative="path"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Sources
      </Link>
      <PageHeader
        title={source.name}
        icon={<SourceLogo s={source} title={module?.title} className="size-12" />}
        {...(lede && { lede })}
      >
        <Activity s={source} className="text-sm" />
      </PageHeader>
      <div className="grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-4">
        {source.type === "browser" ? (
          <>
            <WebsiteSetup source={source} />
            <Addresses source={source} />
            <Panel id="not-counted" title="Left out of your numbers" lede="So a visitor is someone who might buy.">
              <NotCounted source={source} />
            </Panel>
          </>
        ) : source.type === "server" ? (
          <ServerSetup source={source} />
        ) : (
          <AppBody source={source} module={module} />
        )}
        {!source.page && <PhoneCountry source={source} />}
        {source.apart && (
          <Panel
            id="apart"
            title="Kept apart from your other one"
            lede={`Two accounts can both have an order 101. This one's orders and customers start with ${source.apart}-, so they are never mixed up.`}
          >
            <p className="text-sm">
              If this shop&apos;s own pages send orders too, ask your developer to send the order id the same way, such
              as <span className="font-mono">{source.apart}-101</span>. Otherwise each is counted twice.
            </p>
          </Panel>
        )}
        {module && (
          <div className="px-5">
            <CodeLink url={module.code} added={!!module.plugin} />
          </div>
        )}
        {source.module !== "csv" && <Stop source={source} title={module?.title} pull={module?.kind === "pull"} />}
      </div>
    </>
  );
}

// B342: stops it, and keeps what it brought. What would change is said before it does.
function Stop({ source, title, pull }: { source: Source; title: string | undefined; pull: boolean }) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [costs, setCosts] = useState(false);
  const manage = can(ws, "manage");
  const q = useQuery({
    queryKey: ["source-removal", path, source.id],
    enabled: manage,
    queryFn: () => get<Removal>(`${path}/sources/${source.id}/removal`),
  });
  if (!manage) return null;
  const r = q.data;
  const name = title ?? sourceName(source.name);
  async function remove() {
    try {
      await call("DELETE", `${path}/sources/${source.id}${costs ? "?costs=remove" : ""}`);
      await qc.invalidateQueries({ queryKey: ["sources", path] });
      if (costs) await qc.invalidateQueries({ queryKey: ["performance", path] });
      void navigate("../../sources", { relative: "path" });
      toast.success(`${sourceName(source.name)} removed`);
    } catch (err) {
      showError(err);
    }
  }
  async function pause(paused: boolean) {
    try {
      await call("PATCH", `${path}/sources/${source.id}`, { paused });
      await qc.invalidateQueries({ queryKey: ["sources", path] });
      toast.success(paused ? `${sourceName(source.name)} is paused` : `${sourceName(source.name)} is on again`);
    } catch (err) {
      showError(err);
    }
  }
  const reads = !!source.cost || pull;
  const list = (names: string[]) => new Intl.ListFormat("en").format(names);
  const kept = source.cost ? "The costs it read stay in your reports." : "Everything it brought stays in your reports.";
  // Each only when it is so for this one.
  const changes = !r
    ? []
    : [
        source.type === "browser"
          ? "Visits stop counting at once, even with the tag still on your site."
          : source.type === "server"
            ? "What your server sends is turned away."
            : source.asks
              ? "Visitors aren't asked any more. Until another banner tells Olanva what they allow, nothing new goes to your tools."
              : source.page
                ? "It stops counting on your site."
                : "Nothing new comes in from it.",
        r.lastDay > 0 &&
          `It is still in use. It sent ${count(r.lastDay)} ${r.lastDay === 1 ? "event" : "events"} in the last day.`,
        r.alone.length > 0 &&
          `${list(r.alone)} ${r.alone.length === 1 ? "comes" : "come"} from nowhere else, so new ones stop showing in Performance and going to your ad tools.`,
        r.tools.length > 0 &&
          `${list(r.tools)} ${r.tools.length === 1 ? "takes" : "take"} events only from here, so ${r.tools.length === 1 ? "it gets" : "they get"} no more.`,
        r.onPage.length > 0 &&
          `${list(r.onPage)} ${r.onPage.length === 1 ? "counts" : "count"} on this site, so ${r.onPage.length === 1 ? "it stops" : "they stop"} too.`,
        r.alerts.length > 0 &&
          `The ${r.alerts.length === 1 ? "alert" : "alerts"} ${list(r.alerts)} ${r.alerts.length === 1 ? "is" : "are"} deleted.`,
        r.keyed
          ? "Its saved key is deleted. To use it again you connect it again."
          : "You can put it back at any time.",
      ].filter((x): x is string => !!x);
  return (
    <Panel
      id="stop"
      title={source.pausedAt ? `Paused ${ago(source.pausedAt)}` : "Pause or remove"}
      lede={
        source.pausedAt
          ? source.asks
            ? "Visitors aren't asked, so nothing new goes to your tools until you resume."
            : `Nothing comes in from it. ${reads ? "When you resume, it reads what changed meanwhile." : "What happens while it is paused isn't counted."}`
          : `Pause it to stop for a while. It keeps its settings${r?.keyed ? " and its key" : ""}, and ${reads ? "catches up when you resume" : source.asks ? "visitors aren't asked meanwhile, so nothing new goes to your tools" : "what happens meanwhile isn't counted"}. Remove it when you're done with it.`
      }
    >
      {r?.waits && (
        <p className="mb-3 text-sm">
          To remove it, first pick another source for {r.waits} under Tracking and publish, as that is taken from here.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant={source.pausedAt ? "default" : "outline"}
          size="sm"
          onClick={() => void pause(!source.pausedAt)}
        >
          {source.pausedAt ? "Resume" : "Pause it"}
        </Button>
        <Confirm
          title={`Remove ${name}?`}
          description={
            <span className="grid gap-3">
              <span>{costs ? "The costs it read leave your reports too." : kept} From now on:</span>
              <span role="list" aria-label="What changes" className="grid gap-1.5 text-foreground">
                {changes.map((x) => (
                  <span role="listitem" key={x} className="flex gap-2">
                    <Circle aria-hidden className="mt-1.5 size-1.5 shrink-0 fill-current" /> {x}
                  </span>
                ))}
              </span>
              {source.cost && (
                <span className="flex items-center gap-2 text-foreground">
                  <Checkbox id="costs-too" checked={costs} onCheckedChange={(v) => setCosts(v === true)} />
                  <label htmlFor="costs-too">Take its costs out of my reports too, as it was the wrong account</label>
                </span>
              )}
            </span>
          }
          action="Remove"
          onConfirm={() => void remove()}
          {...(!source.pausedAt && { instead: { label: "Pause it instead", onClick: () => void pause(true) } })}
        >
          <Button variant="ghost" size="sm" disabled={!r || !!r.waits}>
            Remove it
          </Button>
        </Confirm>
      </div>
    </Panel>
  );
}

// B189: a connected app's address or schedule, what arrived, what was turned away, and its settings.
function AppBody({ source, module }: { source: Source; module: Connector | undefined }) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const health = useQuery({
    queryKey: ["source-health", path, source.id],
    queryFn: () => get<SourceHealth>(`${path}/sources/${source.id}/health`),
    refetchInterval: 30_000,
  });
  const [editing, setEditing] = useState(false);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!module) return;
    try {
      await call("PATCH", `${path}/sources/${source.id}`, {
        settings: readSettings(module.settings, new FormData(e.currentTarget)),
      });
      await qc.invalidateQueries({ queryKey: ["sources", path] });
      setEditing(false);
    } catch (err) {
      showError(err);
    }
  }

  const h = health.data;
  const costs = module?.kind === "costs";
  const pull = module?.kind === "pull" || costs;
  const page = module?.kind === "page";
  return (
    <>
      {health.error && <Failed error={health.error} retry={() => health.refetch()} />}
      {h && (
        <>
          {page ? (
            <OnPage source={source} module={module!} days={h.days} />
          ) : pull ? (
            <Panel id="pull" title={`Reading from ${module!.title}`}>
              <p className="text-sm">
                {h.lastOkAt
                  ? `Last good read ${ago(h.lastOkAt)}.`
                  : costs
                    ? "Not read yet. The first read starts within a minute and takes the last 90 days."
                    : "Not read yet. The first read starts within five minutes and takes only what changed since you connected."}
              </p>
              {h.lastError && (
                <Alert variant="destructive" className="mt-3">
                  <TriangleAlert />
                  <AlertTitle>The last read failed {ago(h.lastError.at)}</AlertTitle>
                  <AlertDescription>
                    {h.lastError.message}.{" "}
                    {costs
                      ? "It tries again within the hour."
                      : "The next read continues from where the last good one stopped."}
                  </AlertDescription>
                </Alert>
              )}
            </Panel>
          ) : (
            <Panel
              id="hook"
              title="Webhook address"
              lede={
                module?.secrets.length
                  ? "Paste it into the app's webhook settings, with the same signing secret."
                  : "Paste it into the app's webhook settings. Share it with that app only."
              }
            >
              {h.hookUrl ? (
                <InputGroup>
                  <InputGroupInput
                    readOnly
                    value={h.hookUrl}
                    aria-label="Webhook address"
                    className="font-mono text-xs"
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <InputGroupAddon align="inline-end">
                    <CopyButton value={h.hookUrl!} label={"Copy the webhook address"} />
                  </InputGroupAddon>
                </InputGroup>
              ) : (
                <div className="text-sm text-muted-foreground">
                  <p>
                    Olanva doesn&apos;t know its public address yet, so it can&apos;t show this one. Ask whoever runs
                    Olanva to set it.
                  </p>
                  <Reveal label="For whoever runs Olanva" className="mt-2">
                    <p className="mt-1">
                      Set OLANVA_COLLECTOR_URL to the collector&apos;s public address. This source&apos;s address is
                      that followed by /v1/hooks/{source.id}.
                    </p>
                  </Reveal>
                </div>
              )}
            </Panel>
          )}
          {costs && source.cost && (
            <Panel id="cost" title="What it cost">
              <p className="text-sm">
                {source.cost.spend ? (
                  <>
                    <span className="font-semibold">{money(source.cost.spend, source.cost.currency)}</span> in the last
                    30 days.{" "}
                    <Link to="../../performance" relative="path" className="font-medium underline underline-offset-4">
                      See what it brought
                    </Link>
                  </>
                ) : (
                  "Nothing in the last 30 days."
                )}
              </p>
            </Panel>
          )}
          {!costs && !page && (
            <Panel id="received" title="What arrived">
              <div className="grid gap-5 sm:grid-cols-2">
                {!pull && (
                  <p className="text-sm sm:col-span-2">
                    {h.lastOkAt ? `Last good webhook ${ago(h.lastOkAt)}.` : "Nothing has arrived yet."}
                  </p>
                )}
                {pull && h.days.length === 0 && (
                  <p className="text-sm sm:col-span-2">Nothing has changed in {module!.title} since you connected.</p>
                )}
                {h.days.length > 0 && (
                  <>
                    <DayCounts
                      title="Received"
                      label="Received per day"
                      days={h.days.map((d) => ({ day: d.day, count: d.received }))}
                    />
                    <DayCounts
                      title="Turned away"
                      label="Rejected per day"
                      days={h.days.map((d) => ({ day: d.day, count: d.rejected }))}
                    />
                    {h.days.some((d) => d.suppressed > 0) && (
                      <DayCounts
                        title="Dropped as erased people's"
                        label="Dropped as erased people's, per day"
                        days={h.days.map((d) => ({ day: d.day, count: d.suppressed }))}
                      />
                    )}
                  </>
                )}
              </div>
            </Panel>
          )}
          {!costs && !page && (
            <Panel id="rejected" title="Turned away">
              {h.rejections.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing has been turned away.</p>
              ) : (
                <ul aria-label="Rejections" className="divide-y rounded-lg border">
                  {h.rejections.map((r) => (
                    <li key={r.reason} className="grid gap-1 px-3 py-2.5">
                      <p className="text-sm">
                        <span className="font-medium">{r.reason}</span>
                        <span className="text-muted-foreground">
                          {" "}
                          {plural(r.count, "time")}, last {ago(r.lastSeenAt)}
                        </span>
                      </p>
                      {r.sample && (
                        <Reveal label="The latest one">
                          <pre className="mt-2 overflow-x-auto rounded-lg bg-muted/60 px-3 py-2 font-mono text-xs">
                            {r.sample}
                          </pre>
                        </Reveal>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          )}
        </>
      )}
      {module && (
        <Panel
          id="settings"
          title="Settings"
          action={
            can(ws, "manage") &&
            !editing && (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                Change settings
              </Button>
            )
          }
        >
          {editing ? (
            <form onSubmit={save} className="grid gap-5">
              <FieldGroup>
                <SettingFields schema={module.settings} current={source.settings} />
              </FieldGroup>
              <div className="flex gap-2">
                <Button type="submit">Save settings</Button>
                <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
              {Object.entries(module.settings.properties ?? {}).map(([k, p]) => (
                <div key={k} className="contents">
                  <dt className="text-muted-foreground">{p.title ?? words(k)}</dt>
                  <dd className="break-all">{shown(source.settings[k] ?? p.default, p.pick)}</dd>
                </div>
              ))}
            </dl>
          )}
        </Panel>
      )}
    </>
  );
}

// B360: a consent banner shows only while Consent hears its answers, which is part of the draft.
function AsksConsent({ sites, module }: { sites: string[]; module: Connector }) {
  const { ws } = useWorkspace();
  const draft = useDraft();
  const on = new Intl.ListFormat("en").format(sites);
  if (!draft.data) return null;
  const consent = (draft.data.config.consent as ConsentItem | undefined) ?? DEFAULT_CONSENT;
  const heard = consent.adapter.adapter === "api";
  const waits = draft.data.changes.some((c) => c.item === "consent");
  if (!heard)
    return (
      <Panel
        id="on-page"
        title="Not showing yet"
        lede={`Consent is set to "${TOOLS[consent.adapter.adapter].label}", so this banner stays away.`}
      >
        {can(ws, "edit") ? (
          <Button
            disabled={draft.save.isPending}
            onClick={() =>
              draft.save.mutate((cfg) => {
                cfg.consent = {
                  ...((cfg.consent as ConsentItem | undefined) ?? DEFAULT_CONSENT),
                  adapter: { adapter: "api" },
                };
                return cfg;
              })
            }
          >
            Use this banner
          </Button>
        ) : (
          <p className="text-sm">Ask someone who can change the setup to pick Olanva&apos;s banner under Consent.</p>
        )}
      </Panel>
    );
  return (
    <Panel
      id="on-page"
      title={waits ? "Publish to show it" : "Asking your visitors"}
      lede={waits ? `It shows on ${on} within a minute of publishing.` : `On ${on}.`}
    >
      {!waits && <p className="text-sm">{module.tryIt}</p>}
      <p className={waits ? "text-sm" : "mt-3 text-sm"}>
        It asks about each choice under{" "}
        <Link to="../../consent" relative="path" className="font-medium underline underline-offset-4">
          Consent
        </Link>
        . Nothing goes to your tools until a visitor answers.
      </p>
      <OwnCode module={module} />
      <Reveal label="Make other scripts wait too" className="mt-3">
        <p className="mt-2 text-sm text-muted-foreground">
          Olanva holds back only what goes through it. For your developer: mark any other script on your site, such as a
          chat or a video, and it runs once the visitor allows what it needs.
        </p>
        <CodeBox
          code={`<script type="text/plain" data-olanva-needs="${consent.purposes.includes("marketing") ? "marketing" : (consent.purposes[0] ?? "analytics")}" src="https://..."></script>`}
          label="Copy the example"
        />
      </Reveal>
    </Panel>
  );
}

function CodeBox({ code, label }: { code: string; label: string }) {
  return (
    <div className="mt-2 flex items-start gap-2 rounded-lg border bg-muted/50 py-2 pr-2 pl-3">
      <pre className="min-w-0 flex-1 overflow-x-auto py-1 font-mono text-xs leading-relaxed">{code}</pre>
      <CopyButton value={code} label={label} />
    </div>
  );
}

function OwnCode({ module }: { module: Connector }) {
  if (!module.ownCode) return null;
  return (
    <Reveal label="Use your own design" className="mt-4">
      <p className="mt-2 text-sm text-muted-foreground">
        For your developer. It goes anywhere on the site after the Olanva tag, and the plugin does the rest.
      </p>
      <CodeBox code={module.ownCode} label="Copy the code" />
    </Reveal>
  );
}

// B340: which sites it runs on, and how many it counted.
function OnPage({ source, module, days }: { source: Source; module: Connector; days: SourceHealth["days"] }) {
  const { title } = module;
  const sites = useSources()
    .data?.filter((s) => s.type === "browser")
    .flatMap((s) => s.origins.map((o) => o.replace(/^https?:\/\//, "")));
  if (sites && !sites.length)
    return (
      <Panel
        id="on-page"
        title="Add your website first"
        lede={
          module.asksConsent
            ? "The banner comes with the Olanva tag, and no website has one yet."
            : `${title} is counted by the Olanva tag, and no website has one yet.`
        }
      >
        <Button asChild>
          <Link to="../../sources?do=add" relative="path">
            Add your website
          </Link>
        </Button>
      </Panel>
    );
  if (module.asksConsent) return sites ? <AsksConsent sites={sites} module={module} /> : null;
  return (
    <Panel
      id="on-page"
      title={source.page?.month ? `${count(source.page.month)} in 30 days` : "None counted yet"}
      {...(sites && { lede: `Watching ${new Intl.ListFormat("en").format(sites)}.` })}
    >
      {source.page?.month ? (
        <DayCounts
          title="Counted"
          label="Counted per day"
          days={days.map((d) => ({ day: d.day, count: d.received }))}
        />
      ) : (
        <p className="text-sm">
          {module.tryIt ?? "Open a page with it on your site and send one yourself."} It is counted here within a
          minute.
        </p>
      )}
      {!!source.page?.month && module.tryIt && (
        <p className="mt-4 text-sm text-muted-foreground">
          To see it yourself: {module.tryIt.charAt(0).toLowerCase() + module.tryIt.slice(1)}
        </p>
      )}
      <OwnCode module={module} />
    </Panel>
  );
}

// A saved setting in words: text as it is, a list or map as lines.
function shown(v: unknown, pick?: JsonSchema["pick"]): React.ReactNode {
  if (pick === "colour" && typeof v === "string")
    return (
      <span className="inline-flex items-center gap-2">
        <span aria-hidden className="size-4 rounded-sm border" style={{ background: v }} /> {v}
      </span>
    );
  if (v === undefined || v === null || v === "") return <span className="text-muted-foreground">Not set</span>;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "object")
    return (
      Object.entries(v as Record<string, unknown>)
        .map(([a, b]) => `${a}: ${String(b)}`)
        .join(", ") || <span className="text-muted-foreground">Not set</span>
    );
  return String(v);
}

function Panel({
  id,
  title,
  lede,
  action,
  children,
}: {
  id: string;
  title: string;
  lede?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="rounded-xl border bg-card p-5">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id={id} className="text-lg font-semibold">
            {title}
          </h2>
          {lede && <p className="mt-0.5 text-sm text-muted-foreground">{lede}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

// B276: the addresses a website's events are taken from, and any that has the tag and isn't on the list.
function Addresses({ source }: { source: Source }) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const health = useQuery({
    queryKey: ["source-health", path, source.id],
    queryFn: () => get<SourceHealth>(`${path}/sources/${source.id}/health`),
    refetchInterval: 15_000,
  });
  const manage = can(ws, "manage");
  const away = (health.data?.rejections ?? [])
    .filter((r) => r.reason.startsWith("site "))
    .map((r) => ({ origin: r.reason.slice(5), at: r.lastSeenAt }))
    .filter((r) => !source.origins.includes(r.origin));
  async function save(origins: string[], said: string) {
    setBusy(true);
    try {
      await call("PATCH", `${path}/sources/${source.id}`, { origins });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["sources", path] }),
        qc.invalidateQueries({ queryKey: ["source-health", path, source.id] }),
        qc.invalidateQueries({ queryKey: ["attention", path] }),
      ]);
      setText("");
      toast.success(said);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  const add = (o: string) => save([...source.origins, o], `Visits to ${hostOf(o)} count from now on`);
  return (
    <Panel
      id="addresses"
      title="Where your site lives"
      lede="Visits count only from these addresses, so nobody else can send you theirs."
    >
      {away.length > 0 && (
        <ul aria-label="Turned away" className="mb-4 grid gap-2">
          {away.map((a) => (
            <li
              key={a.origin}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-caution-soft px-4 py-3"
            >
              <p className="min-w-0 flex-1 basis-56">
                <span className="font-semibold break-all">{hostOf(a.origin)}</span> has your tag, but isn&apos;t on the
                list. Last tried {ago(a.at)}. Add it only if it&apos;s yours.
              </p>
              {manage && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => void add(a.origin)}
                  aria-label={`Add ${hostOf(a.origin)}`}
                >
                  Add it
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <ul aria-label="Addresses" className="divide-y rounded-lg border">
        {source.origins.map((o) => (
          <li key={o} className="flex items-center justify-between gap-3 py-1.5 pr-1.5 pl-4">
            <span className="min-w-0 py-1 break-all">{o.startsWith("http://") ? o : hostOf(o)}</span>
            {manage && source.origins.length > 1 && (
              <Confirm
                title={`Stop counting ${hostOf(o)}?`}
                description="Visits there are turned away from now on. What already came in stays."
                action="Remove"
                onConfirm={() =>
                  void save(
                    source.origins.filter((x) => x !== o),
                    `Visits to ${hostOf(o)} no longer count`,
                  )
                }
              >
                <Button variant="ghost" size="sm" aria-label={`Remove ${hostOf(o)}`}>
                  Remove
                </Button>
              </Confirm>
            )}
          </li>
        ))}
      </ul>
      {manage && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const o = text.trim();
            if (o) void add(/^https?:\/\//.test(o) ? o : `https://${o}`);
          }}
          className="mt-3 flex flex-wrap gap-2"
        >
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-label="Another address"
            placeholder="www.yoursite.com"
            inputMode="url"
            autoCapitalize="off"
            spellCheck={false}
            className="min-w-0 flex-1 basis-56"
          />
          <Button type="submit" variant="outline" disabled={busy || !text.trim()}>
            Add address
          </Button>
        </form>
      )}
    </Panel>
  );
}

type SiteCheck = { origins: { origin: string; loads: boolean; tag: boolean; forward: boolean }[] };
const hostOf = (o: string) => o.replace(/^https?:\/\//, "");

// B224: the website's three steps, each ticking from what Olanva sees, and a check of the site on request.
// Addresses a site builder owns, where no one else can add a subdomain.
const BUILDERS = [
  { suffix: "myshopify.com", name: "Shopify" },
  { suffix: "webflow.io", name: "Webflow" },
  { suffix: "wixsite.com", name: "Wix" },
  { suffix: "squarespace.com", name: "Squarespace" },
];

// B229: a site on Shopify, Webflow, Wix or Squarespace can't pass a path on, so it collects
// through a subdomain of its own instead.
function CollectHost({ source }: { source: Source }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const base = source.origins[0] ? new URL(source.origins[0]).hostname.replace(/^www\./, "") : "your-site.com";

  async function save(collectHost: string | null) {
    setBusy(true);
    try {
      await call("PATCH", `${path}/sources/${source.id}`, { collectHost });
      await qc.invalidateQueries({ queryKey: ["sources", path] });
      toast.success(collectHost ? "Collecting through your subdomain" : "Back to /_e/ on your site");
      setOpen(false);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  if (source.collectHost)
    return (
      <Confirm
        title="Switch back to /_e/?"
        description="Put the new tag on your site first. Pages still carrying the subdomain tag stop sending once you switch."
        action="Switch back"
        onConfirm={() => void save(null)}
      >
        <Button variant="link" size="sm" className="mt-1 h-auto px-0" disabled={busy}>
          Switch back to /_e/
        </Button>
      </Confirm>
    );
  const builder = BUILDERS.find((b) => base.endsWith(`.${b.suffix}`));
  const others = [...new Set(source.origins.map((o) => new URL(o).hostname.replace(/^www\./, "")))].filter(
    (h) => h !== base && !h.endsWith(`.${base}`),
  );
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          My site can&apos;t do this
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            void save(String(new FormData(e.currentTarget).get("host") ?? ""));
          }}
        >
          <DialogHeader>
            <DialogTitle>Use a subdomain instead</DialogTitle>
            <DialogDescription>
              For Shopify, Webflow, Wix, Squarespace and other sites that can&apos;t pass /_e/ on. Safari forgets
              returning visitors after 7 days this way.
            </DialogDescription>
          </DialogHeader>
          {builder ? (
            <Alert>
              <TriangleAlert />
              <AlertDescription>
                {base} belongs to {builder.name}, so only they can add names under it. Connect your own domain to the
                site first, then come back.
              </AlertDescription>
            </Alert>
          ) : (
            <>
              <Field>
                <FieldLabel htmlFor="collect-host">Subdomain</FieldLabel>
                <Input id="collect-host" name="host" defaultValue={`collect.${base}`} required autoFocus />
                <FieldDescription>
                  Any unused name under {base}. You add one DNS record for it next.
                  {others.length > 0 && ` Visitors on ${others.join(", ")} count as new on every page this way.`}
                </FieldDescription>
              </Field>
              <DialogFooter>
                <Button type="submit" disabled={busy}>
                  {busy && <Spinner />}
                  Use this subdomain
                </Button>
              </DialogFooter>
            </>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}

function WebsiteSetup({ source }: { source: Source }) {
  const { ws, path } = useWorkspace();
  const [check, setCheck] = useState<SiteCheck>();
  const [checking, setChecking] = useState(false);
  const arrived = source.everSent;
  const every = (k: "forward" | "tag") => !!check && check.origins.every((o) => o[k]);

  async function run() {
    setChecking(true);
    try {
      const r = await call<SiteCheck>("POST", `${path}/sources/${source.id}/check`);
      setCheck(r);
      if (r.origins.every((o) => o.forward && o.tag)) toast.success("Your site is set up");
      else if (r.origins.some((o) => !o.loads))
        toast.warning(
          `Couldn't open ${r.origins
            .filter((o) => !o.loads)
            .map((o) => hostOf(o.origin))
            .join(", ")}`,
        );
    } catch (err) {
      showError(err);
    } finally {
      setChecking(false);
    }
  }

  const host = source.collectHost;
  const record = source.collector && /^[\d.]+$/.test(source.collector) ? "A" : "CNAME";
  const steps: Step[] = [
    host
      ? {
          id: "forward",
          done: arrived || every("forward"),
          title: `${host} points to Olanva`,
          body: (
            <>
              <p>
                Add this record where your domain is managed. Whoever runs Olanva also adds a certificate for {host}.
              </p>
              <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 rounded-lg bg-muted/60 px-3 py-2.5 text-xs">
                <dt className="text-muted-foreground">Type</dt>
                <dd className="col-span-2 font-mono">{record}</dd>
                <dt className="text-muted-foreground">Name</dt>
                <dd className="col-span-2 font-mono">{host.split(".")[0]}</dd>
                <dt className="text-muted-foreground">Points to</dt>
                <dd className="font-mono break-all">{source.collector ?? "your Olanva collector's address"}</dd>
                <dd>
                  {source.collector && <CopyButton value={source.collector} label="Copy where it points" text="Copy" />}
                </dd>
              </dl>
              <p className="mt-2 text-xs text-muted-foreground">
                Safari forgets returning visitors after 7 days this way. A site with a Content-Security-Policy also
                allows {host} in it.
              </p>
              {can(ws, "manage") && <CollectHost source={source} />}
            </>
          ),
        }
      : {
          id: "forward",
          done: arrived || every("forward"),
          title: "Your site passes /_e/ on to Olanva",
          body: (
            <>
              <p>
                A one-time change on your site&apos;s server, made by your developer. Tracking then runs as part of your
                own site, so Safari and ad blockers don&apos;t cut it short.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {can(ws, "edit") && <SendToEngineer />}
                {can(ws, "manage") && <CollectHost source={source} />}
              </div>
            </>
          ),
        },
    {
      id: "tag",
      done: arrived || every("tag"),
      title: "The tag is on every page",
      body: (
        <>
          <p>
            Paste it before &lt;/head&gt; on every page. Or add it in your tag manager as a Custom HTML tag that fires
            on all pages.
          </p>
          {source.tag && (
            <div className="relative mt-2">
              <pre
                aria-label="Tag"
                className="overflow-x-auto rounded-lg bg-muted/60 py-3 pr-12 pl-3 font-mono text-xs leading-relaxed text-foreground"
              >
                {source.tag}
              </pre>
              <span className="absolute top-1.5 right-1.5">
                <CopyButton value={source.tag} label="Copy the tag" />
              </span>
            </div>
          )}
        </>
      ),
    },
    {
      id: "visit",
      done: arrived,
      title: arrived ? "Visits are arriving" : "Your first visit arrives",
      body: arrived ? (
        <p>
          {source.lastEventAt ? `Last event ${ago(source.lastEventAt)}.` : "Quiet for over a week."}{" "}
          <Link to="../../events" relative="path" className="font-medium text-foreground underline underline-offset-4">
            See them in Events
          </Link>
        </p>
      ) : (
        <p className="flex items-center gap-2">
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-caution opacity-60 motion-reduce:animate-none" />
            <span className="relative inline-flex size-2 rounded-full bg-caution" />
          </span>
          Waiting. Open your site in another tab, and this ticks within seconds.
        </p>
      ),
    },
  ];

  return (
    <Panel
      id="setup"
      title={arrived ? "On your site" : "Get it on your site"}
      lede={
        arrived
          ? "Everything works. Check again after a site change."
          : "Three steps. Each ticks itself when Olanva sees it."
      }
      action={
        can(ws, "edit") && (
          <Button variant="outline" size="sm" onClick={run} disabled={checking}>
            {checking ? <Spinner /> : <RefreshCw />}
            Check my site
          </Button>
        )
      }
    >
      <Steps steps={steps} />
      {check && (
        <div className="mt-5 grid gap-3 animate-in fade-in slide-in-from-top-1 duration-300">
          {check.origins.map((o) => (
            <ul
              key={o.origin}
              aria-label={`Check of ${hostOf(o.origin)}`}
              className="grid gap-1.5 rounded-lg border bg-muted/40 p-3 text-sm"
            >
              <li className="font-medium">{hostOf(o.origin)}</li>
              <Result
                ok={o.loads}
                yes="The page opens"
                no="The page didn't open. Is the address right, and is the site up?"
              />
              {o.loads && (
                <Result
                  ok={o.tag}
                  yes="The tag is in the page"
                  no={
                    arrived
                      ? "The tag isn't in the page's code. Fine, your tag manager adds it."
                      : "The tag isn't in the page's code. Fine if your tag manager adds it."
                  }
                  soft={arrived}
                />
              )}
              {o.loads && (
                <Result
                  ok={o.forward}
                  yes="/_e/ reaches Olanva"
                  no="/_e/ doesn't reach Olanva yet. That's your developer's part."
                />
              )}
            </ul>
          ))}
        </div>
      )}
    </Panel>
  );
}

function Result({ ok, yes, no, soft = false }: { ok: boolean; yes: string; no: string; soft?: boolean }) {
  return (
    <li className="flex items-start gap-2">
      {ok ? (
        <Check className="mt-0.5 size-4 shrink-0 text-flow" aria-label="Yes" />
      ) : (
        <X className={cn("mt-0.5 size-4 shrink-0", soft ? "text-muted-foreground" : "text-fault")} aria-label="No" />
      )}
      <span className={ok ? "" : "text-muted-foreground"}>{ok ? yes : no}</span>
    </li>
  );
}

type Step = { id: string; done: boolean; title: string; body: React.ReactNode };

// A step that ticks while the page is open pops its mark.
function Steps({ steps }: { steps: Step[] }) {
  const was = useRef<Set<string>>(undefined);
  const fresh = new Set(was.current ? steps.filter((s) => s.done && !was.current!.has(s.id)).map((s) => s.id) : []);
  useEffect(() => {
    was.current = new Set(steps.filter((s) => s.done).map((s) => s.id));
  });
  return (
    <ol aria-label="Setup steps" className="grid grid-cols-[minmax(0,1fr)]">
      {steps.map((s, n) => (
        <li key={s.id} className="relative flex gap-4 pb-6 last:pb-0">
          {n < steps.length - 1 && (
            <span
              aria-hidden
              className={cn(
                "absolute top-7 bottom-1 left-[11px] w-0.5 transition-colors duration-500",
                s.done ? "bg-flow" : "bg-border",
              )}
            />
          )}
          {s.done ? (
            <Check
              className={cn(
                "relative size-6 shrink-0 rounded-full bg-flow p-1 text-flow-foreground",
                fresh.has(s.id) && "animate-pop",
              )}
              role="img"
              aria-label="Done"
            />
          ) : (
            <Circle className="relative size-6 shrink-0 text-input" strokeWidth={2.5} role="img" aria-label="Not yet" />
          )}
          <div className="min-w-0 flex-1">
            <p className="font-medium">{s.title}</p>
            <div className="mt-1 text-sm text-muted-foreground">{s.body}</div>
          </div>
        </li>
      ))}
    </ol>
  );
}

// A server's keys for the developer. The secret comes only once, right after it is made.
function ServerSetup({ source }: { source: Source }) {
  const { ws } = useWorkspace();
  const location = useLocation();
  const navigate = useNavigate();
  // Kept in memory and taken out of history, so a reload or Back can't show it again.
  const [secret] = useState(() => (location.state as { secret?: string } | null)?.secret);
  useEffect(() => {
    if (location.state) void navigate(".", { replace: true, state: null });
  }, [location.state, navigate]);
  return (
    <>
      {secret && (
        <Alert className="border-caution/40 bg-caution-soft">
          <KeyRound />
          <AlertTitle>Copy the secret now</AlertTitle>
          <AlertDescription>
            <p>It&apos;s shown this once. Your developer keeps it in the server&apos;s settings, never in a page.</p>
            <InputGroup className="mt-2 max-w-md">
              <InputGroupInput
                readOnly
                value={secret}
                aria-label="Secret"
                className="font-mono text-xs"
                onFocus={(e) => e.currentTarget.select()}
              />
              <InputGroupAddon align="inline-end">
                <CopyButton value={secret} label="Copy the secret" />
              </InputGroupAddon>
            </InputGroup>
          </AlertDescription>
        </Alert>
      )}
      <Panel
        id="keys"
        title="For your developer"
        lede="Your server sends events with this key. The install page has the code."
        action={can(ws, "edit") && <SendToEngineer />}
      >
        <Field>
          <FieldLabel htmlFor="write-key">Write key</FieldLabel>
          <InputGroup className="max-w-md">
            <InputGroupInput
              id="write-key"
              readOnly
              value={source.writeKey}
              className="font-mono text-xs"
              onFocus={(e) => e.currentTarget.select()}
            />
            <InputGroupAddon align="inline-end">
              <CopyButton value={source.writeKey} label="Copy the write key" />
            </InputGroupAddon>
          </InputGroup>
          <FieldDescription>
            {source.auth === "secret"
              ? "Each request also carries the secret, shown once when this source was added."
              : "This source takes events with the key alone."}
          </FieldDescription>
        </Field>
      </Panel>
      <Panel id="arrived" title="What arrived">
        <p className="text-sm">
          {source.lastEventAt
            ? `Last event ${ago(source.lastEventAt)}, ${count(source.lastDay)} in the last day.`
            : source.everSent
              ? "Quiet for over a week."
              : "Nothing yet. Events show here once your server sends its first one."}
        </p>
      </Panel>
    </>
  );
}

// Every two-letter code the browser can name, less the ones that are not places with phones.
const REGIONS = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
const NOT_COUNTRIES = new Set(["CP", "DG", "EA", "EU", "EZ", "IC", "QO", "TA", "UN", "XA", "XB", "ZZ"]);
const COUNTRIES = (() => {
  const out: { code: string; name: string }[] = [];
  const A = 65;
  for (let i = 0; i < 26; i++)
    for (let j = 0; j < 26; j++) {
      const code = String.fromCharCode(A + i, A + j);
      const name = NOT_COUNTRIES.has(code) ? undefined : REGIONS.of(code);
      // Old aliases such as UK name the same place as GB. The first code wins.
      if (name && name !== code && !out.some((c) => c.name === name)) out.push({ code, name });
    }
  return out.sort((a, b) => a.name.localeCompare(b.name));
})();
const countryName = (c: string) => REGIONS.of(c) ?? c;

// B45: the country a local phone number is read as, so ad platforms can match it.
function PhoneCountry({ source }: { source: Source }) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  async function pick(c: string | null) {
    setOpen(false);
    if (c === source.country) return;
    try {
      await call("PATCH", `${path}/sources/${source.id}`, { country: c });
      toast.success(
        c
          ? `Local numbers from ${source.name} are read as ${countryName(c)}`
          : `${source.name} sends only numbers with a country code`,
      );
    } catch (err) {
      showError(err);
    }
    await qc.invalidateQueries({ queryKey: ["sources", path] });
  }
  const none = "None. Only numbers with a country code";
  return (
    <Panel
      id="phones"
      title="Phone numbers"
      lede="Ad platforms match a phone number only with its country code, like +1 415 555 0107. A number typed without one, like (415) 555-0107, is read as this country."
    >
      <Field>
        <FieldLabel htmlFor="phone-country">Country for local numbers</FieldLabel>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              id="phone-country"
              variant="outline"
              role="combobox"
              aria-expanded={open}
              disabled={!can(ws, "manage")}
              className="w-full justify-between font-normal sm:w-80"
            >
              <span className="truncate">{source.country ? countryName(source.country) : none}</span>
              <ChevronsUpDown className="opacity-50" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
            <Command label="Search countries">
              <CommandInput placeholder="Search countries" />
              <CommandList>
                <CommandEmpty>No country by that name.</CommandEmpty>
                <CommandGroup>
                  <CommandItem value="none only with a country code" onSelect={() => pick(null)}>
                    {none}
                    <Check className={cn("ml-auto", source.country ? "opacity-0" : "")} />
                  </CommandItem>
                  {COUNTRIES.map((c) => (
                    <CommandItem key={c.code} value={`${c.name} ${c.code}`} onSelect={() => pick(c.code)}>
                      {c.name}
                      <Check className={cn("ml-auto", source.country === c.code ? "" : "opacity-0")} />
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </Field>
    </Panel>
  );
}
