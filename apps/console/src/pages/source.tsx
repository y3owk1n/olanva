import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/app/shell";
import { call, get, type Connector, type JsonSchema, type Source, type SourceHealth } from "@/lib/api";
import { DayCounts } from "@/lib/day-counts";
import { ago } from "@/lib/format";
import { can, Failed, showError, useWorkspace } from "@/lib/workspace";
import { Field } from "./health";

const NAME = /^[a-z][a-z0-9_-]{0,62}$/;
// signingSecret reads as "Signing secret".
const words = (key: string) => key.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()).replace(/ (.)/g, (m) => m.toLowerCase());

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
            <label key={k} className="flex items-center gap-2 text-sm">
              <input type="checkbox" name={k} defaultChecked={value === true} className="size-4" />
              {label}
            </label>
          );
        if (p.enum)
          return (
            <div key={k} className="grid gap-2">
              <Label htmlFor={`s-${k}`}>{label}</Label>
              <select id={`s-${k}`} name={k} defaultValue={String(value ?? "")} className="h-9 rounded-md border bg-transparent px-3 text-sm">
                {p.enum.map((o) => (
                  <option key={String(o)} value={String(o)}>
                    {String(o)}
                  </option>
                ))}
              </select>
            </div>
          );
        if (p.type === "object")
          return (
            <div key={k} className="grid gap-2">
              <Label htmlFor={`s-${k}`}>{label}</Label>
              <Textarea
                id={`s-${k}`}
                name={k}
                rows={2}
                className="font-mono text-[13px]"
                defaultValue={Object.entries((value as Record<string, string>) ?? {})
                  .map(([a, b]) => `${a}: ${b}`)
                  .join("\n")}
              />
              {p.description && <p className="text-sm text-muted-foreground">{p.description}</p>}
            </div>
          );
        return <Field key={k} label={label} name={k} required={required.has(k)} defaultValue={value === undefined ? "" : String(value)} {...(p.description ? { hint: p.description } : {})} />;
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
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Connect an app</DialogTitle>
          </DialogHeader>
          {connectors.error && <Failed error={connectors.error} retry={() => connectors.refetch()} />}
          <div className="grid gap-2">
            <Label htmlFor="c-module">App</Label>
            <select id="c-module" value={module?.name ?? ""} onChange={(e) => setChosen(e.target.value)} className="h-9 rounded-md border bg-transparent px-3 text-sm">
              {(connectors.data ?? []).map((c) => (
                <option key={c.name} value={c.name}>
                  {c.title}
                </option>
              ))}
            </select>
          </div>
          {module && (
            <>
              {module.guide.length > 0 && (
                <ol aria-label={`Where to find ${module.title}'s settings`} className="grid list-decimal gap-1.5 rounded-md bg-muted py-3 pr-4 pl-9 text-sm">
                  {module.guide.map((g) => (
                    <li key={g}>{g}</li>
                  ))}
                </ol>
              )}
              <Field label="Name" name="__name" required placeholder="forms" className="font-mono" />
              {module.secrets.map((k) => (
                <Field key={k} label={words(k)} name={`__secret_${k}`} type="password" required hint="Stored sealed. Only its last four characters are shown again." />
              ))}
              <SettingFields schema={module.settings} />
            </>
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
  return (
    <div className="grid gap-10">
      <PageHeader title={source.name} {...(module && { lede: module.kind === "pull" ? `${module.title}, read every five minutes` : `${module.title}, sending to its own address` })} />
      <p>
        <Link to="../settings#sources" relative="path" className="text-sm underline">
          All sources
        </Link>
      </p>
      {health.error && <Failed error={health.error} retry={() => health.refetch()} />}
      {h && (
        <>
          {module?.kind === "pull" ? (
            <section aria-labelledby="pull" className="grid gap-2">
              <h2 id="pull" className="text-xl font-semibold">
                Reading from {module.title}
              </h2>
              <p>{h.lastOkAt ? `Last good read ${ago(h.lastOkAt)}.` : "Not read yet. The first read starts within five minutes and takes only what changed since you connected."}</p>
              {h.lastError && (
                <p role="alert" className="max-w-2xl text-destructive">
                  The last read failed {ago(h.lastError.at)}: {h.lastError.message}. The next read continues from where the last good one stopped.
                </p>
              )}
            </section>
          ) : (
          <section aria-labelledby="hook" className="grid gap-2">
            <h2 id="hook" className="text-xl font-semibold">
              Webhook address
            </h2>
            {h.hookUrl ? (
              <Input readOnly value={h.hookUrl} aria-label="Webhook address" className="max-w-2xl font-mono text-[13px]" onFocus={(e) => e.currentTarget.select()} />
            ) : (
              <p className="max-w-2xl text-muted-foreground">
                The collector's address followed by <code className="font-mono text-[13px]">/v1/hooks/{source.id}</code>. An admin can set FW_COLLECTOR_URL so this shows in full.
              </p>
            )}
            <p className="text-muted-foreground">Paste it into the app's webhook settings, with the same signing secret.</p>
          </section>
          )}
          <section aria-labelledby="received" className="grid gap-2">
            <h2 id="received" className="text-xl font-semibold">
              What arrived
            </h2>
            {module?.kind !== "pull" && <p>{h.lastOkAt ? `Last good webhook ${ago(h.lastOkAt)}.` : "Nothing has arrived yet."}</p>}
            {module?.kind === "pull" && h.days.length === 0 && <p>Nothing has changed in {module.title} since you connected.</p>}
            {h.days.length > 0 && (
              <>
                <DayCounts label="Received per day" days={h.days.map((d) => ({ day: d.day, count: d.received }))} />
                <DayCounts label="Rejected per day" days={h.days.map((d) => ({ day: d.day, count: d.rejected }))} />
                {h.days.some((d) => d.suppressed > 0) && <DayCounts label="Dropped as erased people's, per day" days={h.days.map((d) => ({ day: d.day, count: d.suppressed }))} />}
              </>
            )}
          </section>
          <section aria-labelledby="rejected" className="grid gap-2">
            <h2 id="rejected" className="text-xl font-semibold">
              Turned away
            </h2>
            {h.rejections.length === 0 ? (
              <p className="text-muted-foreground">Nothing has been turned away.</p>
            ) : (
              <ul aria-label="Rejections" className="divide-y border-y">
                {h.rejections.map((r) => (
                  <li key={r.reason} className="grid gap-1 py-3">
                    <p>
                      <span className="font-medium">{r.reason}</span>
                      <span className="text-muted-foreground">
                        {" "}
                        {r.count} times, last {ago(r.lastSeenAt)}
                      </span>
                    </p>
                    {r.sample && (
                      <details>
                        <summary className="cursor-pointer text-sm text-muted-foreground">The latest one</summary>
                        <pre className="mt-2 overflow-x-auto rounded-md bg-muted p-3 font-mono text-[13px]">{r.sample}</pre>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
      {module && (
        <section aria-labelledby="settings" className="grid max-w-xl gap-4">
          <div className="flex items-baseline justify-between">
            <h2 id="settings" className="text-xl font-semibold">
              Settings
            </h2>
            {can(ws, "manage") && !editing && (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                Change settings
              </Button>
            )}
          </div>
          {editing ? (
            <form onSubmit={save} className="grid gap-4">
              <SettingFields schema={module.settings} current={source.settings} />
              <div className="flex gap-2">
                <Button type="submit">Save settings</Button>
                <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-sm">
              {Object.entries(module.settings.properties ?? {}).map(([k, p]) => (
                <div key={k} className="contents">
                  <dt className="text-muted-foreground">{p.title ?? words(k)}</dt>
                  <dd className="font-mono text-[13px] break-all">{JSON.stringify(source.settings[k] ?? null)}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      )}
    </div>
  );
}
