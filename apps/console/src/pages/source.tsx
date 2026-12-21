import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { ArrowLeft, Plug, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Reveal } from "@/components/reveal";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/app/shell";
import { call, get, type Connector, type JsonSchema, type Source, type SourceHealth } from "@/lib/api";
import { DayCounts } from "@/lib/day-counts";
import { ago } from "@/lib/format";
import { can, Failed, showError, useWorkspace } from "@/lib/workspace";
import { TextField } from "@/components/text-field";

const NAME = /^[a-z][a-z0-9_-]{0,62}$/;
// signingSecret reads as "Signing secret".
const words = (key: string) =>
  key
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (c) => c.toUpperCase())
    .replace(/ (.)/g, (m) => m.toLowerCase())
    .replace(/^Api\b/, "API");

const useConnectors = () => useQuery({ queryKey: ["source-catalogue"], queryFn: () => get<{ connectors: Connector[] }>("/api/v1/source-catalogue").then((r) => r.connectors) });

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
        return <TextField key={k} label={label} name={k} required={required.has(k)} defaultValue={value === undefined ? "" : String(value)} {...(p.description ? { hint: p.description } : {})} />;
      })}
    </>
  );
}

// D27: an app that sends its own records, with its secret saved in a new connection (D32).
export function ConnectApp() {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const connectors = useConnectors();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string>();
  const module = connectors.data?.find((c) => c.name === chosen) ?? connectors.data?.[0];

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!module) return;
    const f = new FormData(e.currentTarget);
    const name = String(f.get("__name") ?? "").trim();
    if (!NAME.test(name)) return showError(new Error("A name is lowercase letters, digits, - and _, starting with a letter"));
    const secrets = Object.fromEntries(module.secrets.map((k) => [k, String(f.get(`__secret_${k}`) ?? "").trim()]));
    const connection = `${name}-${Date.now().toString(36)}`;
    try {
      await call("PUT", `${path}/connections/${connection}`, { module: module.name, secrets });
      const r = await call<{ source: { id: string } }>("POST", `${path}/sources`, { name, type: "connector", module: module.name, connection, settings: readSettings(module.settings, f) });
      await qc.invalidateQueries({ queryKey: ["sources", path] });
      setOpen(false);
      navigate(`../sources/${r.source.id}`, { relative: "path" });
    } catch (err) {
      showError(err);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">Connect an app</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-5">
          <DialogHeader>
            <DialogTitle>Connect an app</DialogTitle>
            <DialogDescription>Its records arrive as events, like any other source.</DialogDescription>
          </DialogHeader>
          {connectors.error && <Failed error={connectors.error} retry={() => connectors.refetch()} />}
          <Field>
            <FieldLabel htmlFor="c-module">App</FieldLabel>
            <Select value={module?.name ?? ""} onValueChange={setChosen}>
              <SelectTrigger id="c-module" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(connectors.data ?? []).map((c) => (
                  <SelectItem key={c.name} value={c.name}>
                    {c.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {module && (
            <FieldGroup key={module.name}>
              {module.guide.length > 0 && (
                <ol aria-label={`Where to find ${module.title}'s settings`} className="grid gap-2 rounded-lg border bg-muted/50 p-3 text-sm">
                  {module.guide.map((g, i) => (
                    <li key={g} className="flex gap-2.5">
                      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-background text-xs font-medium tabular-nums ring-1 ring-border">{i + 1}</span>
                      {g}
                    </li>
                  ))}
                </ol>
              )}
              <TextField label="Name" name="__name" required placeholder={module.name} hint="Lowercase, as it shows in event lists." />
              {module.secrets.map((k) => (
                <TextField key={k} label={words(k)} name={`__secret_${k}`} type="password" required hint="Stored sealed. Only its last four characters are shown again." />
              ))}
              <SettingFields schema={module.settings} />
            </FieldGroup>
          )}
          <DialogFooter>
            <Button type="submit" disabled={!module}>
              Connect
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// B189: where the app sends, when it last worked, and what was turned away and why.
export function SourcePage() {
  const { ws, path } = useWorkspace();
  const { id } = useParams();
  const qc = useQueryClient();
  const sources = useQuery({ queryKey: ["sources", path], queryFn: () => get<{ sources: Source[] }>(`${path}/sources`).then((r) => r.sources) });
  const health = useQuery({ queryKey: ["source-health", path, id], queryFn: () => get<SourceHealth>(`${path}/sources/${id}/health`), refetchInterval: 30_000 });
  const connectors = useConnectors();
  const source = sources.data?.find((s) => s.id === id);
  const module = connectors.data?.find((c) => c.name === source?.module);
  const [editing, setEditing] = useState(false);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!module || !source) return;
    try {
      await call("PATCH", `${path}/sources/${source.id}`, { settings: readSettings(module.settings, new FormData(e.currentTarget)) });
      await qc.invalidateQueries({ queryKey: ["sources", path] });
      setEditing(false);
    } catch (err) {
      showError(err);
    }
  }

  if (sources.error) return <Failed error={sources.error} retry={() => sources.refetch()} />;
  if (!sources.data) return null;
  if (!source) return <p className="text-muted-foreground">No such source.</p>;
  const h = health.data;
  const pull = module?.kind === "pull";
  return (
    <>
      <Link to="../../settings?tab=sources" relative="path" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Sources
      </Link>
      <PageHeader
        title={source.name}
        icon={
          <span className="flex size-12 items-center justify-center rounded-lg bg-secondary text-muted-foreground">
            <Plug className="size-5" />
          </span>
        }
        {...(module && { lede: pull ? `${module.title}, read every five minutes` : `${module.title}, sending to its own address` })}
      />
      {health.error && <Failed error={health.error} retry={() => health.refetch()} />}
      <div className="grid max-w-3xl gap-4">
        {h && (
          <>
            {pull ? (
              <Panel id="pull" title={`Reading from ${module!.title}`}>
                <p className="text-sm">{h.lastOkAt ? `Last good read ${ago(h.lastOkAt)}.` : "Not read yet. The first read starts within five minutes and takes only what changed since you connected."}</p>
                {h.lastError && (
                  <Alert variant="destructive" className="mt-3">
                    <TriangleAlert />
                    <AlertTitle>The last read failed {ago(h.lastError.at)}</AlertTitle>
                    <AlertDescription>{h.lastError.message}. The next read continues from where the last good one stopped.</AlertDescription>
                  </Alert>
                )}
              </Panel>
            ) : (
              <Panel id="hook" title="Webhook address" lede="Paste it into the app's webhook settings, with the same signing secret.">
                {h.hookUrl ? (
                  <InputGroup>
                    <InputGroupInput readOnly value={h.hookUrl} aria-label="Webhook address" className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
                    <InputGroupAddon align="inline-end">
                      <CopyButton value={h.hookUrl!} label={"Copy the webhook address"} />
                    </InputGroupAddon>
                  </InputGroup>
                ) : (
                  <div className="text-sm text-muted-foreground">
                    <p>Fluxwren doesn&apos;t know its public address yet, so it can&apos;t show this one. Ask whoever runs Fluxwren to set it.</p>
                    <Reveal label="For whoever runs Fluxwren" className="mt-2">
                      <p className="mt-1">
                        Set FW_COLLECTOR_URL to the collector&apos;s public address. This source&apos;s address is that followed by /v1/hooks/{source.id}.
                      </p>
                    </Reveal>
                  </div>
                )}
              </Panel>
            )}
            <Panel id="received" title="What arrived">
              <div className="grid gap-5 sm:grid-cols-2">
                {!pull && <p className="text-sm sm:col-span-2">{h.lastOkAt ? `Last good webhook ${ago(h.lastOkAt)}.` : "Nothing has arrived yet."}</p>}
                {pull && h.days.length === 0 && <p className="text-sm sm:col-span-2">Nothing has changed in {module!.title} since you connected.</p>}
                {h.days.length > 0 && (
                  <>
                    <DayCounts title="Received" label="Received per day" days={h.days.map((d) => ({ day: d.day, count: d.received }))} />
                    <DayCounts title="Turned away" label="Rejected per day" days={h.days.map((d) => ({ day: d.day, count: d.rejected }))} />
                    {h.days.some((d) => d.suppressed > 0) && <DayCounts title="Dropped as erased people's" label="Dropped as erased people's, per day" days={h.days.map((d) => ({ day: d.day, count: d.suppressed }))} />}
                  </>
                )}
              </div>
            </Panel>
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
                          {r.count} times, last {ago(r.lastSeenAt)}
                        </span>
                      </p>
                      {r.sample && (
                        <Reveal label="The latest one">
                          <pre className="mt-2 overflow-x-auto rounded-lg bg-muted/60 px-3 py-2 font-mono text-xs">{r.sample}</pre>
                        </Reveal>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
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
                    <dd className="break-all">{shown(source.settings[k])}</dd>
                  </div>
                ))}
              </dl>
            )}
          </Panel>
        )}
      </div>
    </>
  );
}

// A saved setting in words: text as it is, a list or map as lines.
function shown(v: unknown): React.ReactNode {
  if (v === undefined || v === null || v === "") return <span className="text-muted-foreground">Not set</span>;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "object")
    return Object.entries(v as Record<string, unknown>)
      .map(([a, b]) => `${a}: ${String(b)}`)
      .join(", ") || <span className="text-muted-foreground">Not set</span>;
  return String(v);
}

function Panel({ id, title, lede, action, children }: { id: string; title: string; lede?: string; action?: React.ReactNode; children: React.ReactNode }) {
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
