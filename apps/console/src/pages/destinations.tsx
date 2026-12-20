import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { DEFAULT_CONSENT } from "@fluxwren/consent";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/app/shell";
import { call, get, type Connection, type Destination, type JsonSchema, type Module, type Path, type Rule } from "@/lib/api";
import { ago, itemLabel } from "@/lib/format";
import { SavedInput } from "@/lib/saved-input";
import { can, Failed, showError, useDraft, useWorkspace } from "@/lib/workspace";

const CATEGORY: Record<Module["category"], string> = { ads: "Ad platforms", analytics: "Analytics", messaging: "Messaging", other: "Other" };
const NAME = /^[a-z][a-z0-9_-]{0,62}$/;

function useCatalogue() {
  return useQuery({ queryKey: ["catalogue"], queryFn: () => get<{ modules: Module[] }>("/catalogue").then((r) => r.modules), staleTime: Infinity });
}
function useConnections() {
  const { path } = useWorkspace();
  return useQuery({ queryKey: ["connections", path], queryFn: () => get<{ connections: Connection[] }>(`${path}/connections`).then((r) => r.connections) });
}

export function Destinations() {
  const { ws } = useWorkspace();
  const draft = useDraft();
  const catalogue = useCatalogue();
  const modules = new Map((catalogue.data ?? []).map((m) => [m.name, m]));
  const pending = new Map((draft.data?.changes ?? []).map((c) => [c.item, c.change]));
  const entries = Object.entries(draft.data?.config.destinations ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (draft.error) return <Failed error={draft.error} retry={() => draft.refetch()} />;

  return (
    <>
      <PageHeader title="Destinations" lede="The tools your events go to. Changes here wait in the draft until someone publishes them.">
        {can(ws, "edit") && <AddDestination />}
      </PageHeader>
      {entries.length === 0 ? (
        <p className="text-muted-foreground">No destinations yet. Add one and publish it, and events start flowing to it with no change to your site.</p>
      ) : (
        <ul className="divide-y border-y">
          {entries.map(([name, d]) => (
            <li key={name}>
              <Link to={name} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-4 hover:text-ring">
                <span className="text-lg font-medium">{modules.get(d.module)?.title ?? d.module}</span>
                <span className="font-mono text-sm text-muted-foreground">{name}</span>
                {!d.enabled && <span className="text-sm text-muted-foreground">Off</span>}
                {pending.has(`destinations.${name}`) && <span className="ml-auto text-sm font-medium text-draft">Unpublished {pending.get(`destinations.${name}`) === "added" ? "addition" : "change"}</span>}
              </Link>
            </li>
          ))}
          {[...pending].filter(([i, c]) => i.startsWith("destinations.") && c === "removed").map(([i]) => (
            <li key={i} className="py-4 text-muted-foreground">
              {itemLabel(i)} <span className="text-sm font-medium text-draft">removed in the draft</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function AddDestination() {
  const catalogue = useCatalogue();
  const [module, setModule] = useState<Module>();
  const [open, setOpen] = useState(false);
  const groups = Object.entries(CATEGORY)
    .map(([k, title]) => ({ title, modules: (catalogue.data ?? []).filter((m) => m.category === k) }))
    .filter((g) => g.modules.length);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setModule(undefined);
      }}
    >
      <DialogTrigger asChild>
        <Button>Add destination</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        {module ? (
          <DestinationForm module={module} onDone={() => setOpen(false)} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Add destination</DialogTitle>
              <DialogDescription>Pick where events should go.</DialogDescription>
            </DialogHeader>
            {groups.map((g) => (
              <section key={g.title}>
                <h3 className="mb-2 text-sm font-medium text-muted-foreground">{g.title}</h3>
                <ul className="grid gap-2 sm:grid-cols-2">
                  {g.modules.map((m) => (
                    <li key={m.name}>
                      <button type="button" onClick={() => setModule(m)} className="w-full rounded-md border bg-card px-4 py-3 text-left hover:border-ring focus-visible:outline-2">
                        <span className="font-medium">{m.title}</span>
                        <span className="block text-sm text-muted-foreground">{m.browser ? "Server and browser" : "Server"}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// Settings from the module's JSON Schema. Secrets go to the connection, never the config (B124).
function DestinationForm({ module, name, current, onDone }: { module: Module; name?: string; current?: Destination; onDone: () => void }) {
  const { path } = useWorkspace();
  const draft = useDraft();
  const connections = useConnections();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const props = Object.entries(module.settings.properties ?? {});
  const required = new Set(module.settings.required ?? []);
  const conn = connections.data?.find((c) => c.name === (current?.connection ?? name));

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const key = name ?? String(f.get("__name") ?? "").trim();
    if (!NAME.test(key)) return toast.error("A name is lowercase letters, digits, - and _, starting with a letter");
    if (!name && draft.data?.config.destinations[key]) return toast.error(`There is already a destination named ${key}`);
    const settings: Record<string, unknown> = {};
    const secrets: Record<string, string> = {};
    for (const [k, s] of props) {
      const raw = String(f.get(k) ?? "").trim();
      if (!raw) continue;
      if (module.secrets.includes(k)) secrets[k] = raw;
      else if (s.type === "object") settings[k] = Object.fromEntries(raw.split("\n").map((l) => l.split(/:(.*)/s).map((x) => x.trim())).filter(([h, v]) => h && v));
      else settings[k] = s.type === "number" || s.type === "integer" ? Number(raw) : raw;
    }
    setBusy(true);
    // New secrets go in a new connection, copied from the old one, so they reach the vendor only when the draft is published (D32).
    let connection = current?.connection;
    if (Object.keys(secrets).length) {
      const fresh = `${key}-${Date.now().toString(36)}`;
      try {
        await call("PUT", `${path}/connections/${fresh}`, { module: module.name, secrets, ...(connection ? { copyFrom: connection } : {}) });
        await qc.invalidateQueries({ queryKey: ["connections", path] });
        connection = fresh;
      } catch (err) {
        setBusy(false);
        return showError(err);
      }
    }
    try {
      await draft.save.mutateAsync((c) => {
        c.destinations[key] = {
          ...(current ?? { purposes: [...module.purposes], enabled: true }),
          module: module.name,
          settings,
          ...(connection ? { connection } : {}),
        } as Destination;
        return c;
      });
      toast.success(name ? "Saved to the draft. Nothing changes until it is published" : `${module.title} added to the draft. Publish to start sending`);
      onDone();
      if (!name) navigate(key);
    } catch {
      // useDraft has already said why.
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-5">
      <DialogHeader>
        <DialogTitle>{name ? `${module.title} settings` : `Add ${module.title}`}</DialogTitle>
      </DialogHeader>
      {!name && (
        <div className="grid gap-2">
          <Label htmlFor="d-name">Name</Label>
          <Input id="d-name" name="__name" defaultValue={module.name} required pattern="[a-z][a-z0-9_\-]{0,62}" className="font-mono" />
          <p className="text-sm text-muted-foreground">How this destination is named in reports. Lowercase, such as posthog or posthog-eu.</p>
        </div>
      )}
      {props.map(([k, s]) => {
        const secret = module.secrets.includes(k);
        const value = current?.settings[k];
        return (
          <div key={k} className="grid gap-2">
            <Label htmlFor={`d-${k}`}>
              {s.title ?? k}
              {!required.has(k) && s.default === undefined && <span className="font-normal text-muted-foreground"> optional</span>}
            </Label>
            {s.type === "object" ? (
              <Textarea
                id={`d-${k}`}
                name={k}
                rows={3}
                className="font-mono text-xs"
                placeholder="X-Source: fluxwren"
                defaultValue={value ? Object.entries(value as Record<string, string>).map(([h, v]) => `${h}: ${v}`).join("\n") : ""}
              />
            ) : (
              <Input
                id={`d-${k}`}
                name={k}
                type={secret ? "password" : s.format === "uri" ? "url" : "text"}
                autoComplete="off"
                required={required.has(k) && s.default === undefined && !secret}
                placeholder={secret && conn?.hints[k] ? `Saved, ends in ${conn.hints[k]}. Type to replace` : s.default !== undefined ? String(s.default) : ""}
                defaultValue={secret || value === undefined ? "" : String(value)}
              />
            )}
            {s.description && <p className="text-sm text-muted-foreground">{s.description}</p>}
          </div>
        );
      })}
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          {name ? "Save to draft" : "Add to draft"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function DestinationView() {
  const { ws } = useWorkspace();
  const { name = "" } = useParams();
  const navigate = useNavigate();
  const draft = useDraft();
  const catalogue = useCatalogue();
  const connections = useConnections();
  const [editing, setEditing] = useState(false);
  const d = draft.data?.config.destinations[name];
  const module = catalogue.data?.find((m) => m.name === d?.module);
  if (draft.error) return <Failed error={draft.error} retry={() => draft.refetch()} />;
  if (!draft.data || !catalogue.data) return null;
  if (!d || !module)
    return (
      <>
        <PageHeader title="Destination not found" lede={`There is no destination named ${name} in the draft.`} />
        <Link to=".." relative="path" className="underline underline-offset-4">
          Back to destinations
        </Link>
      </>
    );
  const edit = can(ws, "edit");
  const update = (fn: (x: Destination) => void) =>
    draft.save.mutate((c) => {
      fn(c.destinations[name]!);
      return c;
    });
  const conn = connections.data?.find((c) => c.name === d.connection);
  const settingKeys = Object.keys(module.settings.properties ?? {}).filter((k) => !module.secrets.includes(k));

  return (
    <>
      <PageHeader title={module.title} lede={`Destination ${name}. Every change here waits in the draft until it is published.`}>
        {edit && (
          <Button
            variant="ghost"
            onClick={() => {
              if (!confirm(`Remove ${name} from the draft? It keeps receiving events until the draft is published.`)) return;
              draft.save.mutate((c) => {
                delete c.destinations[name];
                return c;
              });
              navigate("..", { relative: "path" });
            }}
          >
            Remove
          </Button>
        )}
      </PageHeader>

      <div className="grid gap-12 lg:grid-cols-[1fr_20rem]">
        <div className="grid content-start gap-12">
          <Rules d={d} module={module} edit={edit} update={update} />
        </div>
        <aside className="grid content-start gap-8">
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="enabled" className="text-base">
              Sending
            </Label>
            <Switch id="enabled" checked={d.enabled} disabled={!edit} onCheckedChange={(on) => update((x) => void (x.enabled = on))} />
          </div>
          <section>
            <div className="mb-2 flex items-baseline justify-between">
              <h2 className="font-semibold">Settings</h2>
              {edit && (
                <Dialog open={editing} onOpenChange={setEditing}>
                  <DialogTrigger asChild>
                    <Button variant="link" className="h-auto p-0">
                      Edit
                    </Button>
                  </DialogTrigger>
                  <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
                    <DestinationForm module={module} name={name} current={d} onDone={() => setEditing(false)} />
                  </DialogContent>
                </Dialog>
              )}
            </div>
            <dl className="grid gap-2 text-sm">
              {settingKeys.map((k) => (
                <div key={k}>
                  <dt className="text-muted-foreground">{module.settings.properties?.[k]?.title ?? k}</dt>
                  <dd className="font-mono text-[13px] break-all">{shown(d.settings[k] ?? module.settings.properties?.[k]?.default)}</dd>
                </div>
              ))}
              {module.secrets.map((k) => (
                <div key={k}>
                  <dt className="text-muted-foreground">{module.settings.properties?.[k]?.title ?? k}</dt>
                  {/* B124: only that it is set and its last four characters. */}
                  <dd>{conn?.hints[k] ? <>Set, ends in <span className="font-mono">{conn.hints[k]}</span>. Changed by {conn.updatedBy} {ago(conn.updatedAt)}</> : "Not set"}</dd>
                </div>
              ))}
            </dl>
          </section>
          <Purposes d={d} edit={edit} update={update} />
          {edit && <VendorTest name={name} module={module} />}
        </aside>
      </div>
    </>
  );
}

// A header map shows its names only, since values are often credentials.
const shown = (v: unknown) => (v === undefined ? "not set" : typeof v === "object" && v ? Object.keys(v).join(", ") || "none" : String(v));

const PATHS: Record<Path, string> = { server: "From the server", browser: "From the browser", both: "Both, sent once" };

function Rules({ d, module, edit, update }: { d: Destination; module: Module; edit: boolean; update: (fn: (x: Destination) => void) => void }) {
  const [event, setEvent] = useState("");
  const rules = Object.entries(d.events ?? {}).filter(([k]) => k !== "*");
  const others = !d.events || "*" in d.events;
  const paths = (module.browser ? ["server", "browser", "both"] : ["server"]) as Path[];
  const set = (key: string, rule: Rule | null) =>
    update((x) => {
      // No events map means every event on the default path. Writing one rule keeps that with "*".
      x.events ??= { "*": {} };
      if (rule) x.events[key] = rule;
      else delete x.events[key];
    });

  return (
    <section aria-labelledby="rules">
      <h2 id="rules" className="text-xl font-semibold">
        Events sent
      </h2>
      <p className="mt-1 mb-4 text-muted-foreground">Which events go to {module.title}, the path each takes, and the name it arrives under.</p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Event</TableHead>
            <TableHead>Sent</TableHead>
            <TableHead>Arrives as</TableHead>
            <TableHead className="w-0" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rules.map(([k, r]) => (
            <TableRow key={k}>
              <TableCell className="font-mono text-[13px]">{k}</TableCell>
              <TableCell>
                <Select value={r.path ?? module.defaultPath} disabled={!edit || paths.length === 1} onValueChange={(v) => set(k, { ...r, path: v as Path })}>
                  <SelectTrigger size="sm" aria-label={`Path for ${k}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {paths.map((p) => (
                      <SelectItem key={p} value={p}>
                        {PATHS[p]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </TableCell>
              <TableCell>
                <SavedInput
                  saved={r.as ?? ""}
                  placeholder={k}
                  disabled={!edit}
                  aria-label={`Name ${k} arrives as`}
                  className="h-8 font-mono text-[13px]"
                  onSave={(text) => {
                    const as = text.trim();
                    if (as === (r.as ?? "")) return;
                    const { as: _old, ...rest } = r;
                    set(k, as ? { ...rest, as } : rest);
                  }}
                />
              </TableCell>
              <TableCell>
                {edit && (
                  <Button variant="ghost" size="sm" onClick={() => set(k, null)} aria-label={`Stop listing ${k}`}>
                    Remove
                  </Button>
                )}
              </TableCell>
            </TableRow>
          ))}
          <TableRow>
            <TableCell className="text-muted-foreground">Every other event</TableCell>
            <TableCell colSpan={3}>
              <Select
                value={others ? "send" : "skip"}
                disabled={!edit}
                onValueChange={(v) =>
                  update((x) => {
                    x.events ??= {};
                    if (v === "send") x.events["*"] = {};
                    else delete x.events["*"];
                  })
                }
              >
                <SelectTrigger size="sm" aria-label="Every other event">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="send">Sent, {PATHS[module.defaultPath].toLowerCase()}</SelectItem>
                  <SelectItem value="skip">Not sent</SelectItem>
                </SelectContent>
              </Select>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
      {edit && (
        <form
          className="mt-4 flex max-w-md gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const k = event.trim();
            if (!k) return;
            set(k, {});
            setEvent("");
          }}
        >
          <Input value={event} onChange={(e) => setEvent(e.target.value)} placeholder="Order Completed, page, identify" aria-label="Event to add" />
          <Button type="submit" variant="outline">
            Add event
          </Button>
        </form>
      )}
    </section>
  );
}

// Picked from the workspace's purposes (the Consent page). One no longer listed stays
// shown so it can be unticked, since publishing refuses it.
function Purposes({ d, edit, update }: { d: Destination; edit: boolean; update: (fn: (x: Destination) => void) => void }) {
  const draft = useDraft();
  const listed = ((draft.data?.config.consent as { purposes?: string[] } | undefined)?.purposes ?? DEFAULT_CONSENT.purposes);
  const shown = [...listed, ...d.purposes.filter((p) => !listed.includes(p))];
  const set = (p: string, on: boolean) => update((x) => void (x.purposes = on ? [...x.purposes, p] : x.purposes.filter((y) => y !== p)));
  return (
    <section>
      <h2 className="mb-1 font-semibold">Consent purposes</h2>
      <p className="mb-2 text-sm text-muted-foreground">
        The visitor must grant every purpose ticked here before events go to this destination. None ticked means necessary only. The list is on the <Link to="../../consent" relative="path" className="underline underline-offset-4">Consent</Link> page.
      </p>
      <ul className="grid gap-2">
        {shown.map((p) => (
          <li key={p}>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={d.purposes.includes(p)} disabled={!edit} aria-label={`Needs ${p}`} onCheckedChange={(on) => set(p, on === true)} />
              <span className="font-mono">{p}</span>
              {!listed.includes(p) && <span className="text-fault">not a purpose of this workspace, so publishing refuses it</span>}
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}

type TestResult = { ok: boolean; results: { from: string; eventId: string; payload: unknown; ok: boolean; response?: unknown; error?: { message: string } }[]; skipped: { from: string; reason: string }[] };

// B127: recent or chosen events through the vendor's test facility, as the draft has them.
function VendorTest({ name, module }: { name: string; module: Module }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TestResult>();
  if (!module.testMode)
    return (
      <section>
        <h2 className="mb-2 font-semibold">Test</h2>
        <p className="text-sm text-muted-foreground">{module.title} has no test facility, so test is not available. Watch its deliveries on Health instead.</p>
      </section>
    );
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const ids = String(f.get("eventIds") ?? "").split(/[\s,]+/).filter(Boolean);
    const code = String(f.get("code") ?? "").trim();
    setBusy(true);
    try {
      const r = await call<TestResult>("POST", `${path}/destinations/${name}/test`, { ...(ids.length && { eventIds: ids }), ...(code && { code }) });
      setResult(r);
      if (r.ok) toast.success(`${module.title} took the test events`);
      else toast.error(`${module.title} refused a test event`);
      await qc.invalidateQueries({ queryKey: ["checklist", path] });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h2 className="mb-1 font-semibold">Test</h2>
      <p className="mb-3 text-sm text-muted-foreground">Sends events as the draft maps them, under new event ids, to {module.title}&apos;s test facility.</p>
      <form onSubmit={submit} className="grid gap-3">
        {module.testMode === "test_event_code" && (
          <div className="grid gap-1.5">
            <Label htmlFor="test-code">Test code</Label>
            <Input id="test-code" name="code" required placeholder="TEST12345" />
            <p className="text-xs text-muted-foreground">From the Test events screen in {module.title}.</p>
          </div>
        )}
        <div className="grid gap-1.5">
          <Label htmlFor="test-events">Event ids</Label>
          <Input id="test-events" name="eventIds" placeholder="The five most recent" />
        </div>
        <Button type="submit" variant="outline" disabled={busy}>
          Send test
        </Button>
      </form>
      {result && (
        <ul aria-label="Test results" className="mt-4 grid gap-3 text-sm">
          {result.results.map((r) => (
            <li key={r.eventId}>
              <p className="font-medium">{r.ok ? `Taken, from event ${r.from}` : `Refused, from event ${r.from}: ${r.error?.message}`}</p>
              <details>
                <summary className="cursor-pointer text-muted-foreground">What was sent and the answer</summary>
                <pre className="mt-1 overflow-x-auto rounded bg-muted p-2 text-xs">{JSON.stringify({ sent: r.payload, answer: r.ok ? r.response : r.error }, null, 2)}</pre>
              </details>
            </li>
          ))}
          {result.skipped.map((s) => (
            <li key={s.from} className="text-muted-foreground">
              Not sent, event {s.from}: {s.reason}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
