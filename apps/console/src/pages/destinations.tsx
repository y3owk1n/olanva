import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { DEFAULT_CONSENT } from "@olanva/consent";
import { ArrowLeft, Check, ChevronRight, CirclePause, Minus, Plus, Send, Trash2, Webhook, X } from "lucide-react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Badge } from "@/components/ui/badge";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { useAsked } from "@/lib/asked";
import { cn } from "@/lib/utils";
import { CodeLink } from "@/components/code-link";
import { Confirm } from "@/components/confirm";
import { Json, Reveal } from "@/components/reveal";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Logo } from "@/components/logo";
import { CopyButton } from "@/components/copy-button";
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
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/app/shell";
import { EventPicker, useEventNames } from "@/components/event-picker";
import { TestEvents } from "@/components/test-events";
import {
  call,
  get,
  mayUse,
  shortName,
  type AudienceStatus,
  type Condition,
  type Connection,
  type Destination,
  type FieldRule,
  type Health,
  type Listed,
  type Module,
  type StoppedTool,
  type Path,
  type Rule,
  type Scalar,
  type Transform,
} from "@/lib/api";
import { ago, count, deliveries, keyLabel, purposeLabel, sourceName, when } from "@/lib/format";
import { useSources } from "./sources";
import { SavedInput } from "@/lib/saved-input";
import { Week } from "@/components/week";
import { arrival, listed } from "@/lib/tracking";
import { MakerBadge } from "@/components/maker-badge";
import { can, Failed, showError, useDraft, useMe, useWorkspace } from "@/lib/workspace";

export const CATEGORY: Record<Module["category"], string> = {
  ads: "Ad platforms",
  analytics: "Analytics",
  messaging: "Messaging",
  warehouse: "Warehouses",
  other: "CRM and other",
};
const NAME = /^[a-z][a-z0-9_-]{0,62}$/;

// A plugin can add a tool while the console is open (B235), so the list is looked at again after a minute.
const catalogueQuery = {
  queryKey: ["catalogue"],
  queryFn: () => get<{ modules: Module[]; listed: Listed[]; stopped: StoppedTool[] }>("/catalogue"),
  staleTime: 60_000,
};
export function useCatalogue() {
  return useQuery({ ...catalogueQuery, select: (r) => r.modules });
}
// B239: the plugins the index lists that aren't installed here.
export function useListed() {
  return useQuery({ ...catalogueQuery, select: (r) => r.listed });
}
// B242: tools whose plugin is installed but not running.
export function useStopped() {
  return useQuery({ ...catalogueQuery, select: (r) => r.stopped });
}
function useConnections() {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["connections", path],
    queryFn: () => get<{ connections: Connection[] }>(`${path}/connections`).then((r) => r.connections),
  });
}

// A tool as people know it, by its logo. A webhook has none.
export function KindIcon({ module, className }: { module: Module | undefined; className?: string }) {
  return (
    <Logo
      name={module?.name}
      title={module?.title}
      icon={!module || module.name === "webhook" ? Webhook : undefined}
      className={className ?? ""}
    />
  );
}

// What someone gets from sending events to a tool.
export const does = (m: Module) =>
  m.category === "ads"
    ? m.audience
      ? "Audiences for its ads to reach or leave out"
      : "Conversions, so its ads find more buyers"
    : m.category === "analytics"
      ? "Reports and funnels from your events"
      : m.category === "warehouse"
        ? "Every event, for your own queries"
        : m.category === "messaging"
          ? m.audience
            ? "Audiences and events for your campaigns"
            : "Messages when chosen events happen"
          : "Chosen events, to any web address";

export function Destinations() {
  const { ws, path } = useWorkspace();
  const draft = useDraft();
  const catalogue = useCatalogue();
  const health = useQuery({
    queryKey: ["health", path],
    queryFn: () =>
      get<Health>(`${path}/health?tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`),
    refetchInterval: 30_000,
  });
  const modules = new Map((catalogue.data ?? []).map((m) => [m.name, m]));
  const stopped = new Map(
    (useStopped().data ?? []).filter((m) => m.kind === "destination").map((m) => [m.name, m.title]),
  );
  const pending = new Map((draft.data?.changes ?? []).map((c) => [c.item, c.change]));
  const entries = Object.entries(draft.data?.config.destinations ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const removed = [...pending]
    .filter(([i, c]) => i.startsWith("destinations.") && c === "removed")
    .map(([i]) => i.slice("destinations.".length));
  // The key only helps when two destinations share a tool.
  const shared = new Set(entries.map(([, d]) => d.module).filter((m, i, all) => all.indexOf(m) !== i));
  if (draft.error) return <Failed error={draft.error} retry={() => draft.refetch()} />;

  return (
    <>
      <PageHeader title="Destinations" lede="The tools your events go to.">
        {can(ws, "edit") && entries.length > 0 && <AddDestination />}
      </PageHeader>
      {draft.data && entries.length === 0 && removed.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Send />
            </EmptyMedia>
            <EmptyTitle>No destinations yet</EmptyTitle>
            <EmptyDescription>Add one, publish, and events start flowing. No site change needed.</EmptyDescription>
          </EmptyHeader>
          {can(ws, "edit") && (
            <EmptyContent>
              <AddDestination />
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <ItemGroup aria-label="Destinations" className="rounded-xl border bg-card">
          {entries.map(([name, d], i) => {
            const m = modules.get(d.module);
            const change = pending.get(`destinations.${name}`);
            const { sent, failed } = deliveries(health.data?.windows["24h"][name]?.paths);
            const quiet = m?.category === "warehouse" || (m?.audience && !m.events);
            return (
              <div role="listitem" key={name}>
                {i > 0 && <ItemSeparator />}
                <Item asChild className="rounded-none flex-nowrap max-sm:flex-wrap">
                  <Link to={name}>
                    <KindIcon module={m} />
                    <ItemContent className="min-w-0 gap-0.5">
                      <ItemTitle className="text-base">
                        {m?.title ?? stopped.get(d.module) ?? d.module}
                        {shared.has(d.module) && (
                          <span className="text-sm font-normal text-muted-foreground">{name}</span>
                        )}
                      </ItemTitle>
                      <ItemDescription className="truncate">
                        {m ? does(m) : stopped.has(d.module) ? "Its events wait for up to a day" : "Tool not installed"}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions className="gap-4 max-sm:basis-full max-sm:pl-13">
                      {health.data?.days[name] && <Week days={health.data.days[name]} small />}
                      {draft.data?.unfinished[`destinations.${name}`] ? (
                        <Badge variant="secondary">Finish setting up</Badge>
                      ) : (
                        change && (
                          <Badge className="bg-draft/10 text-draft">
                            {change === "added" ? "Not published yet" : "Unpublished changes"}
                          </Badge>
                        )
                      )}
                      {!d.enabled ? (
                        <span className="text-muted-foreground">Off</span>
                      ) : stopped.has(d.module) ? (
                        <Badge variant="destructive">Stopped</Badge>
                      ) : change === "added" || quiet ? null : sent + failed === 0 ? (
                        <span className="text-muted-foreground">None sent in the last day</span>
                      ) : (
                        <span className="flex items-center gap-1.5">
                          <span className={`size-2 rounded-full ${failed ? "bg-fault" : "bg-flow"}`} />
                          {failed ? `${count(failed)} failed of ${count(sent + failed)}` : `${count(sent)} sent`}
                          <span className="text-muted-foreground">in the last day</span>
                        </span>
                      )}
                      <ChevronRight className="size-4 text-muted-foreground max-sm:hidden" />
                    </ItemActions>
                  </Link>
                </Item>
              </div>
            );
          })}
          {removed.map((name) => (
            <div role="listitem" key={name}>
              <ItemSeparator />
              <Item className="rounded-none text-muted-foreground">
                <ItemContent>
                  <ItemTitle className="line-through">{name}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Badge className="bg-draft/10 text-draft">Removed in the draft</Badge>
                </ItemActions>
              </Item>
            </div>
          ))}
        </ItemGroup>
      )}
    </>
  );
}

// A tool of the index that isn't installed, or of a plugin this workspace may not use yet.
type Wanted = {
  package: string;
  name: string;
  title: string;
  category: Module["category"];
  description: string;
  installed: boolean;
};

function AddDestination() {
  const { ws } = useWorkspace();
  const all = useCatalogue();
  const catalogue = { data: all.data?.filter((m) => mayUse(m, ws.id)) };
  const listed = useListed().data?.filter((l) => l.kind === "destination");
  const wants: Wanted[] = [
    ...(all.data ?? [])
      .filter((m) => !mayUse(m, ws.id))
      .map((m) => ({
        package: m.plugin!.package,
        name: m.name,
        title: m.title,
        category: m.category,
        description: m.plugin!.description ?? does(m),
        installed: true,
      })),
    ...(listed ?? []).map((l) => ({ ...l, installed: false })),
  ];
  const [module, setModule] = useState<Module>();
  const [wanted, setWanted] = useState<Wanted>();
  const [open, setOpen] = useAsked("add");
  const [search, setSearch] = useState("");
  const webhook = catalogue.data?.find((m) => m.name === "webhook");
  // The tools page sends people here with the tool picked (B244).
  const [params, setParams] = useSearchParams();
  const add = params.get("add");
  const asked = catalogue.data?.find((m) => m.name === add);
  useEffect(() => {
    if (!asked) return;
    setModule(asked);
    setOpen(true);
    setParams({}, { replace: true });
  }, [asked, setOpen, setParams]);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setModule(undefined);
          setWanted(undefined);
          setSearch("");
        }
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <Plus /> Add destination
        </Button>
      </DialogTrigger>
      <DialogContent
        className={module ? "max-h-[90dvh] overflow-y-auto sm:max-w-xl" : "gap-0 overflow-hidden p-0 sm:max-w-lg"}
      >
        {module ? (
          <DestinationForm module={module} onDone={() => setOpen(false)} onBack={() => setModule(undefined)} />
        ) : wanted ? (
          <NotInstalled plugin={wanted} onBack={() => setWanted(undefined)} />
        ) : (
          <>
            <DialogHeader className="px-5 pt-5 pb-3">
              <DialogTitle>Add destination</DialogTitle>
              <DialogDescription>Pick a tool to send events to.</DialogDescription>
            </DialogHeader>
            <Command label="Search tools" className="rounded-none border-t bg-card">
              <CommandInput placeholder="Search tools" value={search} onValueChange={setSearch} />
              <CommandList className="max-h-[min(60dvh,28rem)]">
                {/* A tool that isn't listed still has a way in: its webhook, shaped in the field mapping. */}
                <CommandEmpty className="grid justify-items-center gap-3 px-6 py-8 text-center text-sm">
                  <p>
                    <span className="font-medium">{search.trim() || "That tool"} isn&apos;t listed yet.</span>
                    <span className="mt-1 block text-muted-foreground">
                      If it takes a webhook, send events there and shape each field to what it expects. Or ask whoever
                      runs Olanva to add it as a plugin.
                    </span>
                  </p>
                  <div className="flex flex-wrap justify-center gap-2">
                    {webhook && (
                      <Button size="sm" variant="outline" onClick={() => setModule(webhook)}>
                        Send by webhook
                      </Button>
                    )}
                    <CopyButton
                      value={`Could you add ${search.trim() || "this tool"} to Olanva as a plugin? We'd like to send our events to it. Tools are added at ${location.origin}/tools`}
                      label="Copy a request for a plugin"
                      text="Copy request"
                    />
                  </div>
                </CommandEmpty>
                {Object.entries(CATEGORY).map(([k, title]) => {
                  const ms = (catalogue.data ?? []).filter((m) => m.category === k);
                  return ms.length === 0 ? null : (
                    <CommandGroup key={k} heading={title}>
                      {ms.map((m) => (
                        <CommandItem
                          key={m.name}
                          value={`${m.title} ${title} ${m.name}`}
                          onSelect={() => setModule(m)}
                          className="gap-3 py-2"
                        >
                          <KindIcon module={m} className="ml-1 size-8" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{m.title}</span>
                            <span className="block truncate text-xs text-muted-foreground">{does(m)}</span>
                          </span>
                          {m.plugin && <MakerBadge plugin />}
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  );
                })}
                {wants.length > 0 && (
                  <CommandGroup heading="An admin adds these first">
                    {wants.map((l) => (
                      <CommandItem
                        key={`${l.package}:${l.name}`}
                        value={`${l.title} ${CATEGORY[l.category]} ${l.package}`}
                        onSelect={() => setWanted(l)}
                        className="py-2"
                      >
                        <span className="min-w-0 flex-1 px-1">
                          <span className="block truncate font-medium">{l.title}</span>
                          <span className="block truncate text-xs text-muted-foreground">{l.description}</span>
                        </span>
                        <MakerBadge plugin />
                      </CommandItem>
                    ))}
                  </CommandGroup>
                )}
              </CommandList>
            </Command>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// B239: a listed plugin that isn't installed. An admin goes on to review it, anyone else has
// a request to send one.
function NotInstalled({ plugin, onBack }: { plugin: Wanted; onBack: () => void }) {
  const { ws } = useWorkspace();
  const admin = useMe().data?.instanceAdmin ?? false;
  return (
    <div className="grid gap-4 p-5">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          {plugin.title} <MakerBadge plugin />
        </DialogTitle>
        <DialogDescription>{plugin.description}</DialogDescription>
      </DialogHeader>
      <p className="text-sm">
        {plugin.installed
          ? admin
            ? "It's installed, but not turned on for this workspace."
            : "An admin turns it on for this workspace first. Then you can set it up here."
          : `A third party made it. ${admin ? "See what it does, then install it." : "An admin adds it to Olanva first. Then it shows up here."}`}
      </p>
      <DialogFooter className="items-center">
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        {admin ? (
          <Button asChild>
            <Link to={`/tools?package=${encodeURIComponent(plugin.package)}`}>
              {plugin.installed ? "Turn it on" : "Review and install"}
            </Link>
          </Button>
        ) : (
          <CopyButton
            value={`Could you ${plugin.installed ? `turn on ${plugin.title} for ${ws.name}` : `add ${plugin.title} to Olanva`}? We'd like to send our events to it: ${location.origin}/tools?package=${encodeURIComponent(plugin.package)}`}
            label="Copy a request for an admin"
            text="Copy request"
          />
        )}
      </DialogFooter>
    </div>
  );
}

// Settings from the module's JSON Schema. Secrets go to the connection, never the config (B124).
function DestinationForm({
  module,
  name,
  current,
  onDone,
  onBack,
}: {
  module: Module;
  name?: string;
  current?: Destination;
  onDone: () => void;
  onBack?: () => void;
}) {
  const { ws, path } = useWorkspace();
  const draft = useDraft();
  const connections = useConnections();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const props = Object.entries(module.settings.properties ?? {});
  const required = new Set(module.settings.required ?? []);
  const conn = connections.data?.find((c) => c.name === (current?.connection ?? name));
  // The tool's own name, or the next free one. Only a second of the same tool needs a better one.
  const [typed, setTyped] = useState<string>();
  const taken = draft.data?.config.destinations ?? {};
  const own = shortName(module.name);
  const free = [own, ...Array.from({ length: 50 }, (_, i) => `${own}-${i + 2}`)].find((n) => !taken[n]) ?? own;
  const called = typed ?? free;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const key = name ?? called.trim();
    if (!NAME.test(key)) return toast.error("A name is small letters, digits, - and _, starting with a letter");
    if (!name && draft.data?.config.destinations[key]) return toast.error(`There is already one named ${key}`);
    const settings: Record<string, unknown> = {};
    const secrets: Record<string, string> = {};
    for (const [k, s] of props) {
      if (s.type === "boolean") {
        settings[k] = f.get(k) === "on";
        continue;
      }
      const raw = String(f.get(k) ?? "").trim();
      if (!raw) continue;
      if (module.secrets.includes(k)) secrets[k] = raw;
      else if (s.type === "object")
        settings[k] = Object.fromEntries(
          raw
            .split("\n")
            .map((l) => l.split(/:(.*)/s).map((x) => x.trim()))
            .filter(([h, v]) => h && v),
        );
      else if (s.type === "array")
        settings[k] = raw
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);
      else settings[k] = s.type === "number" || s.type === "integer" ? Number(raw) : raw;
    }
    setBusy(true);
    // New secrets go in a new connection, copied from the old one, so they reach the vendor only when the draft is published (D32).
    let connection = current?.connection;
    if (Object.keys(secrets).length) {
      const fresh = `${key}-${Date.now().toString(36)}`;
      try {
        await call("PUT", `${path}/connections/${fresh}`, {
          module: module.name,
          secrets,
          ...(connection ? { copyFrom: connection } : {}),
        });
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
          ...(current ?? {
            purposes: [...module.purposes],
            enabled: true,
            ...(module.onlyNamed && { events: { [ws.kind === "leads" ? "Lead Created" : module.onlyNamed]: {} } }),
          }),
          module: module.name,
          settings,
          ...(connection ? { connection } : {}),
        } as Destination;
        return c;
      });
      toast.success(
        name
          ? "Saved to the draft. Nothing changes until it is published"
          : `${module.title} added to the draft. Publish to start sending`,
      );
      onDone();
      if (!name) void navigate(key);
      if (module.checks && Object.keys(secrets).length) await checkConnection(path, key);
    } catch {
      // useDraft has already said why.
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-5">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="-mb-2 inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" /> All tools
        </button>
      )}
      <DialogHeader className="flex-row items-center gap-3">
        <KindIcon module={module} className="size-11" />
        <div className="grid gap-0.5 text-left">
          <DialogTitle>{name ? `${module.title} settings` : `Add ${module.title}`}</DialogTitle>
          <DialogDescription>{does(module)}</DialogDescription>
        </div>
      </DialogHeader>
      {module.guide.length > 0 && (
        <section
          aria-label={`Where to find ${module.title}'s settings`}
          className="rounded-lg border bg-muted/50 px-4 py-3 text-sm"
        >
          <p className="mb-1.5 font-medium">Where to find these</p>
          <ol className="grid list-decimal gap-1.5 pl-5 text-muted-foreground">
            {module.guide.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </section>
      )}
      {props.map(([k, s]) => {
        const secret = module.secrets.includes(k);
        const value = current?.settings[k];
        if (s.type === "boolean")
          return (
            <div key={k} className="grid gap-1.5">
              <div className="flex items-center gap-3">
                <Switch id={`d-${k}`} name={k} defaultChecked={(value ?? s.default) === true} />
                <Label htmlFor={`d-${k}`}>{s.title ?? k}</Label>
              </div>
              {s.description && <p className="text-sm text-muted-foreground">{s.description}</p>}
            </div>
          );
        return (
          <div key={k} className="grid gap-2">
            <Label htmlFor={`d-${k}`}>
              {s.title ?? k}
              {!required.has(k) && s.default === undefined && (
                <span className="font-normal text-muted-foreground"> optional</span>
              )}
            </Label>
            {s.type === "object" ? (
              <Textarea
                id={`d-${k}`}
                name={k}
                rows={3}
                placeholder={Object.entries((s.examples?.[0] ?? { name: "value" }) as Record<string, string>)
                  .map(([h, v]) => `${h}: ${v}`)
                  .join("\n")}
                defaultValue={
                  value
                    ? Object.entries(value as Record<string, string>)
                        .map(([h, v]) => `${h}: ${v}`)
                        .join("\n")
                    : ""
                }
              />
            ) : s.enum ? (
              <Select
                name={k}
                defaultValue={value === undefined ? undefined : String(value)}
                required={required.has(k)}
              >
                <SelectTrigger id={`d-${k}`} className="w-full">
                  <SelectValue placeholder="Choose one" />
                </SelectTrigger>
                <SelectContent>
                  {s.enum.map((v) => (
                    <SelectItem key={String(v)} value={String(v)}>
                      {String(v)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                id={`d-${k}`}
                name={k}
                type={secret ? "password" : s.format === "uri" ? "url" : "text"}
                autoComplete="off"
                required={required.has(k) && s.default === undefined && !secret}
                placeholder={
                  secret && conn?.hints[k]
                    ? `Saved, ends in ${conn.hints[k]}. Type to replace`
                    : s.default !== undefined
                      ? String(s.default)
                      : ""
                }
                defaultValue={
                  secret || value === undefined ? "" : Array.isArray(value) ? value.join(", ") : String(value)
                }
              />
            )}
            {s.description && (
              <p className="text-sm text-muted-foreground">{s.description.replace(/^Optional\.\s*/, "")}</p>
            )}
          </div>
        );
      })}
      {!name && (
        <Reveal label={`Called ${called}`}>
          <div className="mt-2 grid gap-2">
            <Label htmlFor="d-name">Name</Label>
            <Input id="d-name" value={called} onChange={(e) => setTyped(e.target.value)} required autoComplete="off" />
            <p className="text-sm text-muted-foreground">
              How you tell two of the same tool apart, such as {shortName(module.name)}-eu. Small letters, digits and
              dashes.
            </p>
          </div>
        </Reveal>
      )}
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          {name ? "Save to draft" : "Add to draft"}
        </Button>
      </DialogFooter>
    </form>
  );
}

// The credentials checked against the vendor, without sending an event (D19).
async function checkConnection(path: string, name: string) {
  try {
    const r = await call<{ ok: boolean | null; message: string }>("POST", `${path}/destinations/${name}/check`);
    if (r.ok) toast.success(r.message);
    else if (r.ok === false) toast.error(r.message, { duration: 15_000 });
    else toast(r.message);
  } catch (err) {
    showError(err);
  }
}

export function DestinationView() {
  const { ws, path } = useWorkspace();
  const { name = "" } = useParams();
  const navigate = useNavigate();
  const draft = useDraft();
  const catalogue = useCatalogue();
  const connections = useConnections();
  const [editing, setEditing] = useState(false);
  const d = draft.data?.config.destinations[name];
  const module = catalogue.data?.find((m) => m.name === d?.module);
  const stopped = useStopped().data?.find((m) => m.kind === "destination" && m.name === d?.module);
  const admin = useMe().data?.instanceAdmin ?? false;
  if (draft.error) return <Failed error={draft.error} retry={() => draft.refetch()} />;
  if (!draft.data || !catalogue.data) return null;
  const edit = can(ws, "edit");
  const remove = (title: string) => (
    <Confirm
      title={`Remove ${title}?`}
      description={`It keeps receiving events until you publish, and its settings go with it.${d?.enabled ? " Only want it to stop for a while? Turn it off instead, and all of it is kept." : ""}`}
      action="Remove"
      {...(d?.enabled && {
        instead: {
          label: "Turn it off instead",
          onClick: () =>
            draft.save.mutate((c) => {
              c.destinations[name]!.enabled = false;
              return c;
            }),
        },
      })}
      onConfirm={() => {
        draft.save.mutate((c) => {
          delete c.destinations[name];
          return c;
        });
        void navigate("..", { relative: "path" });
      }}
    >
      <Button variant="ghost" className="text-muted-foreground hover:text-destructive">
        <Trash2 /> Remove
      </Button>
    </Confirm>
  );
  if (d && !module)
    return (
      <>
        <Link
          to=".."
          relative="path"
          className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" /> Destinations
        </Link>
        <PageHeader
          title={stopped?.title ?? d.module}
          icon={<KindIcon module={undefined} className="size-12" />}
          meta={<Badge variant="destructive">{stopped ? "Stopped" : "Not installed"}</Badge>}
        >
          {edit && remove(stopped?.title ?? d.module)}
        </PageHeader>
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CirclePause />
            </EmptyMedia>
            <EmptyTitle>{stopped ? "This tool's plugin has stopped" : "This tool isn't installed"}</EmptyTitle>
            <EmptyDescription>
              {stopped
                ? "New events wait for up to a day and go once it runs again. Your other destinations aren't affected."
                : "Events don't reach it. Ask an admin to add its plugin, or remove it here."}
            </EmptyDescription>
          </EmptyHeader>
          {admin ? (
            <EmptyContent>
              <Button asChild variant="outline">
                <Link to={stopped ? `/tools?tool=${stopped.name}` : "/tools"}>
                  {stopped ? "See why" : "Open Tools"}
                </Link>
              </Button>
            </EmptyContent>
          ) : (
            stopped && <EmptyDescription>An admin can see why under Tools.</EmptyDescription>
          )}
        </Empty>
      </>
    );
  if (!d || !module)
    return (
      <>
        <PageHeader title="Destination not found" lede={`There is no destination named ${name} in the draft.`} />
        <Link to=".." relative="path" className="underline underline-offset-4">
          Back to destinations
        </Link>
      </>
    );
  const update = (fn: (x: Destination) => void) =>
    draft.save.mutate((c) => {
      fn(c.destinations[name]!);
      return c;
    });
  const conn = connections.data?.find((c) => c.name === d.connection);
  const change = draft.data.changes.find((c) => c.item === `destinations.${name}`)?.change;
  const needs = draft.data.unfinished[`destinations.${name}`]?.needs;
  const settingKeys = Object.keys(module.settings.properties ?? {}).filter((k) => !module.secrets.includes(k));

  return (
    <>
      <Link
        to=".."
        relative="path"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Destinations
      </Link>
      <PageHeader
        title={module.title}
        icon={<KindIcon module={module} className="size-12" />}
        meta={
          <>
            {name !== d.module && <span>Called {name}</span>}
            {change === "added" ? (
              <Badge className="bg-draft/10 text-draft">Not published yet</Badge>
            ) : (
              <>
                <Badge variant="secondary" className={d.enabled ? "bg-flow/10 text-flow" : ""}>
                  {d.enabled ? "Sending" : "Off"}
                </Badge>
                {change && <Badge className="bg-draft/10 text-draft">Unpublished changes</Badge>}
              </>
            )}
          </>
        }
      >
        {edit && remove(module.title)}
      </PageHeader>
      {needs && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-5 py-4">
          <p>
            <span className="font-semibold">Almost there.</span> It still needs{" "}
            {new Intl.ListFormat("en").format(needs)}.
          </p>
          {edit && <Button onClick={() => setEditing(true)}>Finish setting up</Button>}
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid min-w-0 content-start gap-6">
          {module.category === "warehouse" ? (
            <WarehouseLoads name={name} edit={edit} />
          ) : module.audience ? (
            <>
              <SyncedAudiences name={name} />
              {module.events && <ChosenEvents d={d} module={module} edit={edit} update={update} />}
            </>
          ) : (
            <Rules d={d} module={module} edit={edit} update={update} />
          )}
        </div>
        <aside className="min-w-0 self-start divide-y rounded-xl border bg-card">
          <div className="flex items-center justify-between gap-4 px-5 py-4">
            <div>
              <Label htmlFor="enabled" className="text-base">
                Sending
              </Label>
              <p className="text-xs text-muted-foreground">Takes effect when published</p>
            </div>
            <Switch
              id="enabled"
              checked={d.enabled}
              disabled={!edit}
              onCheckedChange={(on) => update((x) => void (x.enabled = on))}
            />
          </div>
          <section className="px-5 py-4">
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <h2 className="mr-auto font-semibold">Settings</h2>
              {edit && module.checks && (
                <Button variant="link" className="h-auto p-0" onClick={() => checkConnection(path, name)}>
                  Check connection
                </Button>
              )}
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
                  <dd className="break-all">{shown(d.settings[k] ?? module.settings.properties?.[k]?.default)}</dd>
                </div>
              ))}
              {module.secrets.map((k) => (
                <div key={k}>
                  <dt className="text-muted-foreground">{module.settings.properties?.[k]?.title ?? k}</dt>
                  {/* B124: only that it is set and its last four characters. */}
                  <dd>
                    {conn?.hints[k] ? (
                      <>
                        Ends in <span className="font-mono">{conn.hints[k]}</span>, changed {ago(conn.updatedAt)}
                      </>
                    ) : (
                      "Not set"
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
          {module.category !== "warehouse" && (!module.audience || module.events) && (
            <Places d={d} edit={edit} update={update} />
          )}
          <Purposes d={d} edit={edit} update={update} />
          {edit && module.category !== "warehouse" && !module.audience && <VendorTest name={name} module={module} />}
          {module.code && (
            <div className="px-5 py-4">
              <CodeLink url={module.code} added={!!module.plugin} />
            </div>
          )}
        </aside>
      </div>
    </>
  );
}

// A header map shows its names only, since values are often credentials.
const shown = (v: unknown) =>
  typeof v === "boolean"
    ? v
      ? "Yes"
      : "No"
    : (Array.isArray(v)
        ? v.join(", ")
        : typeof v === "object" && v
          ? Object.keys(v).join(", ")
          : v === undefined
            ? ""
            : String(v)) || "Not set";

// The Select value for no `as`, since an item's value cannot be empty.
const USUAL = "__usual";

const PATHS: Record<Path, string> = { server: "From the server", browser: "From the browser", both: "Both, sent once" };

// What the tool gets from the events arriving now, each in its own words, drawn as a line across.
function Arrives({ d, module }: { d: Destination; module: Module }) {
  const known = useEventNames();
  const events = (known.data ?? []).filter((e) => e.count > 0).slice(0, 8);
  if (!module.arrivesAs || !events.length) return null;
  return (
    <div className="mb-10">
      <h2 className="text-xl font-semibold">What {module.title} gets</h2>
      <p className="mt-1 mb-4 text-muted-foreground">
        Your events from the last 30 days, and what {module.title} calls each one.{" "}
        <Link to="../../flow" relative="path" className="text-foreground underline underline-offset-4">
          See how many got there
        </Link>
      </p>
      <ul aria-label={`What ${module.title} gets`} className="grid gap-px overflow-hidden rounded-xl border bg-border">
        {events.map((e) => {
          const { as, own, some, why } = arrival(d, module, e.name);
          return (
            <li
              key={e.name}
              className="grid grid-cols-[minmax(0,1fr)_3.5rem_minmax(0,1fr)] items-center gap-3 bg-card px-4 py-2.5"
            >
              <span className="min-w-0">
                <span className="block truncate font-medium">{e.name}</span>
                <span className="block text-xs text-muted-foreground">{count(e.count)} times</span>
              </span>
              <span aria-hidden className="flex items-center">
                <span className={cn("h-0.5 flex-1", as ? "bg-flow" : "bg-border")} />
                <span className={cn("size-2 rounded-full", as ? "bg-flow" : "border-2 border-border")} />
              </span>
              <span className="min-w-0">
                {as ? (
                  <>
                    <span className="block truncate font-medium">{as}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {own ? "One of its own events" : "A custom event"}
                      {some && ", when its rule allows"}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="block text-muted-foreground">Not sent</span>
                    {why === "unknown" && (
                      <span className="block text-xs text-muted-foreground">
                        {module.title} has no such event. Add it below and pick one.
                      </span>
                    )}
                  </>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Rules({
  d,
  module,
  edit,
  update,
}: {
  d: Destination;
  module: Module;
  edit: boolean;
  update: (fn: (x: Destination) => void) => void;
}) {
  const own = listed(d, module);
  const rules = Object.entries(own).filter(([k]) => k !== "*");
  const others = "*" in own;
  const paths = (module.browser ? ["server", "browser", "both"] : ["server"]) as Path[];
  const set = (key: string, rule: Rule | null) =>
    update((x) => {
      // No events map means every event on the default path. Writing one rule keeps that with "*".
      x.events = { ...listed(x, module) };
      if (rule) x.events[key] = rule;
      else delete x.events[key];
    });

  return (
    <section aria-labelledby="rules">
      <Arrives d={d} module={module} />
      <h2 id="rules" className="text-xl font-semibold">
        Change what it gets
      </h2>
      <p className="mt-1 mb-4 text-muted-foreground">
        Send one event another way, give it another name, or leave it out.
      </p>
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
              <TableCell className="font-mono text-[13px]">{keyLabel(k)}</TableCell>
              <TableCell>
                <Select
                  value={r.off ? "off" : (r.path ?? module.defaultPath)}
                  disabled={!edit}
                  onValueChange={(v) => {
                    const { off: _off, ...rest } = r;
                    set(
                      k,
                      v === "off" ? { ...rest, off: true } : { ...rest, ...(paths.length > 1 && { path: v as Path }) },
                    );
                  }}
                >
                  <SelectTrigger size="sm" aria-label={`Path for ${k}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {paths
                      .filter((p) => p !== "both" || !module.pairs || module.pairs.includes(k))
                      .map((p) => (
                        <SelectItem key={p} value={p}>
                          {PATHS[p]}
                        </SelectItem>
                      ))}
                    <SelectItem value="off">Not sent</SelectItem>
                  </SelectContent>
                </Select>
              </TableCell>
              <TableCell>
                {module.names ? (
                  <Select
                    value={r.as ?? USUAL}
                    disabled={!edit}
                    onValueChange={(v) => {
                      const { as: _old, ...rest } = r;
                      set(k, v === USUAL ? rest : { ...rest, as: v });
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label={`Name ${k} arrives as`}
                      className="w-full font-mono text-[13px]"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={USUAL} className="font-sans">
                        Its usual name
                      </SelectItem>
                      {module.names.map((n) => (
                        <SelectItem key={n} value={n} className="font-mono text-[13px]">
                          {n}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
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
                )}
              </TableCell>
              <TableCell className="whitespace-nowrap">
                <Overrides event={k} rule={r} edit={edit} save={(next) => set(k, next)} />
                {edit && (
                  <Button variant="ghost" size="sm" onClick={() => set(k, null)} aria-label={`Stop listing ${k}`}>
                    Remove
                  </Button>
                )}
              </TableCell>
            </TableRow>
          ))}
          <TableRow>
            <TableCell className="text-muted-foreground">
              {rules.length ? "Every other event" : "Every event"}
            </TableCell>
            {module.onlyNamed ? (
              <TableCell colSpan={3} className="whitespace-normal text-muted-foreground">
                Not sent. {module.title} counts each event it gets as a conversion, so add only those that are.
              </TableCell>
            ) : (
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
            )}
          </TableRow>
        </TableBody>
      </Table>
      {edit && (
        <EventPicker
          label="Event to add"
          placeholder="Add an event"
          value=""
          onChange={(k) => set(k, {})}
          calls
          exclude={rules.map(([k]) => k)}
          className="mt-4 w-full max-w-md"
        />
      )}
    </section>
  );
}

// B213: the events an engagement tool gets, each on the person it already has. None until chosen.
function ChosenEvents({
  d,
  module,
  edit,
  update,
}: {
  d: Destination;
  module: Module;
  edit: boolean;
  update: (fn: (x: Destination) => void) => void;
}) {
  const chosen = Object.entries(d.events ?? {}).filter(([k]) => k !== "*");
  const set = (key: string, rule: Rule | null) =>
    update((x) => {
      x.events ??= {};
      if (rule) x.events[key] = rule;
      else delete x.events[key];
      if (!Object.keys(x.events).length) delete x.events;
    });

  return (
    <section aria-labelledby="chosen-events">
      <h2 id="chosen-events" className="text-xl font-semibold">
        Events
      </h2>
      <p className="mt-1 mb-4 text-muted-foreground">
        Events {module.title} gets, so a journey there can start from them. An event never makes anyone {module.title}{" "}
        can message who was not there already. One that cannot go is skipped, and the delivery log says why.
      </p>
      {chosen.length === 0 ? (
        <p className="mb-4 text-muted-foreground">No events go to {module.title}.</p>
      ) : (
        <Table className="mb-4">
          <TableHeader>
            <TableRow>
              <TableHead>Event</TableHead>
              <TableHead>Arrives as</TableHead>
              <TableHead className="w-0" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {chosen.map(([k, r]) => (
              <TableRow key={k}>
                <TableCell className="font-mono text-[13px]">{k}</TableCell>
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
                    <Button variant="ghost" size="sm" onClick={() => set(k, null)} aria-label={`Stop sending ${k}`}>
                      Remove
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {edit && (
        <EventPicker
          label="Event to send"
          placeholder="Add an event"
          value=""
          onChange={(k) => set(k, {})}
          exclude={chosen.map(([k]) => k)}
          className="w-full max-w-md"
        />
      )}
    </section>
  );
}

// B343: which sites and sources it takes events from, for a business with a pixel for each site.
function Places({
  d,
  edit,
  update,
}: {
  d: Destination;
  edit: boolean;
  update: (fn: (x: Destination) => void) => void;
}) {
  const list = useSources().data;
  if (!list) return null;
  const sites = [
    ...new Set(
      list
        .filter((s) => s.type === "browser")
        .flatMap((s) => s.origins.map((o) => new URL(o).hostname.replace(/^www\./, ""))),
    ),
  ];
  const others = list.filter((s) => s.type !== "browser" && !s.cost && !s.page);
  const here: [string, string][] = [
    ...sites.map((s): [string, string] => [`site:${s}`, s]),
    ...others.map((s): [string, string] => [`source:${s.name}`, sourceName(s.name)]),
  ];
  const gone = (d.from ?? [])
    .filter((f) => !here.some(([k]) => k === f))
    .map((f): [string, string] => [f, f.replace(/^\w+:/, "")]);
  if (here.length + gone.length < 2) return null;
  const all = here.map(([k]) => k);
  const on = d.from ?? all;
  const set = (k: string, yes: boolean) =>
    update((x) => {
      const next = yes ? [...on, k] : on.filter((y) => y !== k);
      if (all.every((y) => next.includes(y))) delete x.from;
      else x.from = next;
    });
  return (
    <section className="px-5 py-4">
      <h2 className="font-semibold">Where from</h2>
      <p className="mt-0.5 mb-3 text-sm text-muted-foreground">
        {d.from
          ? "Only what comes from these. A site or source you add later isn't ticked by itself."
          : "Everywhere. Untick what it shouldn't get, such as another site with its own account."}
      </p>
      <ul className="grid gap-2" aria-label="Where from">
        {[...here, ...gone].map(([k, label]) => (
          <li key={k}>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={on.includes(k)}
                disabled={!edit || (on.length === 1 && on[0] === k)}
                onCheckedChange={(v) => set(k, v === true)}
              />
              <span className="min-w-0 truncate">{label}</span>
              {!here.some(([x]) => x === k) && <span className="text-muted-foreground">not here any more</span>}
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Picked from the workspace's purposes (the Consent page). One no longer listed stays
// shown so it can be unticked, since publishing refuses it.
function Purposes({
  d,
  edit,
  update,
}: {
  d: Destination;
  edit: boolean;
  update: (fn: (x: Destination) => void) => void;
}) {
  const draft = useDraft();
  const listed =
    (draft.data?.config.consent as { purposes?: string[] } | undefined)?.purposes ?? DEFAULT_CONSENT.purposes;
  const shown = [...listed, ...d.purposes.filter((p) => !listed.includes(p))];
  const set = (p: string, on: boolean) =>
    update((x) => void (x.purposes = on ? [...x.purposes, p] : x.purposes.filter((y) => y !== p)));
  return (
    <section className="px-5 py-4">
      <h2 className="font-semibold">Consent</h2>
      <p className="mt-0.5 mb-3 text-sm text-muted-foreground">
        Sent only when the visitor said yes to everything ticked.{" "}
        <Link to="../../consent" relative="path" className="underline underline-offset-4">
          See what each means
        </Link>
      </p>
      <ul className="grid gap-2">
        {shown.map((p) => (
          <li key={p}>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={d.purposes.includes(p)}
                disabled={!edit}
                aria-label={`Needs ${p}`}
                onCheckedChange={(on) => set(p, on === true)}
              />
              <span>{purposeLabel(p)}</span>
              {!listed.includes(p) && <span className="text-fault">not a purpose here, so publishing refuses it</span>}
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}

type TestResult = {
  ok: boolean;
  results: {
    from: string;
    event: string;
    eventId: string;
    payload: unknown;
    ok: boolean;
    response?: unknown;
    error?: { message: string };
  }[];
  skipped: { from: string; event: string; reason: string }[];
};

// B127: recent or chosen events through the vendor's test facility, as the draft has them.
function VendorTest({ name, module }: { name: string; module: Module }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TestResult>();
  const [picked, setPicked] = useState<string[]>([]);
  if (!module.testMode)
    return (
      <section className="px-5 py-4">
        <h2 className="font-semibold">Test</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {module.title} has no test mode. Watch its deliveries on Health.
        </p>
      </section>
    );
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const code = String(f.get("code") ?? "").trim();
    setBusy(true);
    try {
      const r = await call<TestResult>("POST", `${path}/destinations/${name}/test`, {
        ...(picked.length && { eventIds: picked }),
        ...(code && { code }),
      });
      setResult(r);
      await qc.invalidateQueries({ queryKey: ["checklist", path] });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  // A webhook has no vendor test mode, so the test goes to its own URL, flagged. So does a tool
  // someone made, which has a name.
  const own = module.name === "webhook";
  const who = own ? "your URL" : module.title;
  const Who = who.replace(/^./, (c) => c.toUpperCase());
  const taken = result?.results.filter((r) => r.ok).length ?? 0;
  // One reason for every refusal (often the credentials) reads once, at the top.
  const reasons = new Set(result?.results.filter((r) => !r.ok).map((r) => r.error?.message));
  const shared = !taken && reasons.size === 1 ? [...reasons][0] : undefined;
  return (
    <section className="px-5 py-4">
      <h2 className="font-semibold">Test</h2>
      <p className="mt-0.5 mb-3 text-sm text-muted-foreground">
        {module.testMode === "marked" && !own ? (
          <>
            Send your latest events to {module.title} and see its answer. It has no test mode, so it takes them as real
            ones. Each carries the header <code className="font-mono text-[13px]">X-Olanva-Test</code>.
          </>
        ) : own ? (
          <>
            Send your latest events to your URL, marked with{" "}
            <code className="font-mono text-[13px]">&quot;test&quot;: true</code>. Whatever listens there runs on them,
            so use this while you set it up.
          </>
        ) : (
          <>Send your latest events to {module.title}&apos;s test mode and see its answer. Nothing goes live.</>
        )}
      </p>
      <form onSubmit={submit} className="grid gap-3">
        {module.testMode === "test_event_code" && (
          <div className="grid gap-1.5">
            <Label htmlFor="test-code">Test code</Label>
            <Input id="test-code" name="code" required placeholder="TEST12345" />
            <p className="text-xs text-muted-foreground">From the Test events screen in {module.title}.</p>
          </div>
        )}
        <Reveal label="Choose which events">
          <TestEvents picked={picked} onChange={setPicked} />
        </Reveal>
        <Button type="submit" variant="outline" disabled={busy}>
          {busy ? <Spinner /> : <Send />}
          {busy
            ? `Sending to ${who}`
            : picked.length
              ? `Send ${picked.length === 1 ? "it" : `these ${picked.length}`} as a test`
              : "Send test"}
        </Button>
      </form>
      {result && !busy && (
        <div className="mt-4 animate-in fade-in slide-in-from-top-1 duration-200">
          <p className={cn("text-sm font-medium", result.ok ? "text-flow" : "text-fault")}>
            {result.ok
              ? `${Who} took ${taken === 1 ? "the test event" : `all ${taken} test events`}`
              : `${Who} refused ${result.results.length - taken} of ${result.results.length}`}
            {shared && `: ${shared}`}
          </p>
          <ul aria-label="Test results" className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-2.5 text-sm">
            {result.results.map((r, i) => (
              <li key={r.eventId} className="flex min-w-0 gap-2.5">
                <span
                  className={cn(
                    "mt-0.5 grid size-5 shrink-0 animate-pop place-items-center rounded-full",
                    r.ok ? "bg-flow text-flow-foreground" : "bg-fault text-fault-foreground",
                  )}
                  style={{ animationDelay: `${i * 60}ms`, animationFillMode: "both" }}
                >
                  {r.ok ? <Check className="size-3" strokeWidth={3} /> : <X className="size-3" strokeWidth={3} />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{r.event}</p>
                  <p className="text-muted-foreground">
                    {r.ok ? "Taken" : shared ? "Refused" : `Refused: ${r.error?.message}`}
                  </p>
                  <Reveal label="What was sent and the answer" className="mt-0.5">
                    <Json value={{ sent: r.payload, answer: r.ok ? r.response : r.error }} />
                  </Reveal>
                </div>
              </li>
            ))}
            {result.skipped.map((s) => (
              <li key={s.from} className="flex gap-2.5 text-muted-foreground">
                <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border">
                  <Minus className="size-3" />
                </span>
                <p className="min-w-0">
                  <span className="font-medium text-foreground">{s.event}</span> not sent.{" "}
                  {s.reason.replace(/^./, (c) => c.toUpperCase())}
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// A typed value from a text box: numbers and true or false as themselves, the rest as text.
const scalarOf = (t: string): Scalar =>
  t === "true" ? true : t === "false" ? false : t.trim() !== "" && !Number.isNaN(Number(t)) ? Number(t) : t;
const textOf = (v: unknown) => (v === undefined ? "" : String(v));

const OPS: Record<Condition["op"], string> = {
  equals: "equals",
  in: "is one of",
  exists: "is set",
  missing: "is not set",
};
const TRANSFORMS: Record<
  Transform["op"],
  { label: string; param?: "by" | "digits" | "value" | "separator" | "field" }
> = {
  lowercase: { label: "Lowercase" },
  uppercase: { label: "Uppercase" },
  trim: { label: "Trim spaces" },
  toNumber: { label: "As a number" },
  toString: { label: "As text" },
  multiply: { label: "Multiply by", param: "by" },
  divide: { label: "Divide by", param: "by" },
  round: { label: "Round to digits", param: "digits" },
  default: { label: "When missing, use", param: "value" },
  join: { label: "Join list with", param: "separator" },
  pick: { label: "From each product, take", param: "field" },
};

function transformOf(op: Transform["op"], param: string): Transform {
  switch (op) {
    case "multiply":
    case "divide":
      return { op, by: Number(param) };
    case "round":
      return { op, digits: Number(param) || 0 };
    case "default":
      return { op, value: scalarOf(param) };
    case "join":
      return { op, separator: param || "," };
    case "pick":
      return { op, field: param };
    default:
      return { op };
  }
}
const transformText = (t: Transform) => {
  const param =
    "by" in t
      ? t.by
      : "digits" in t
        ? t.digits
        : "value" in t
          ? t.value
          : "separator" in t
            ? `"${t.separator}"`
            : "field" in t
              ? t.field
              : "";
  return `${TRANSFORMS[t.op].label}${param === "" ? "" : ` ${param}`}`;
};

function ConditionEditor({
  label,
  c,
  onChange,
  disabled,
}: {
  label: string;
  c: Condition | undefined;
  onChange: (c: Condition | undefined) => void;
  disabled: boolean;
}) {
  const op = c?.op ?? "always";
  const set = (path: string, next: string, text: string) => {
    if (next === "always") return onChange(undefined);
    const o = next as Condition["op"];
    onChange(
      o === "equals"
        ? { path, op: o, value: scalarOf(text) }
        : o === "in"
          ? {
              path,
              op: o,
              values: text
                .split(",")
                .map((x) => scalarOf(x.trim()))
                .filter((x) => x !== ""),
            }
          : { path, op: o },
    );
  };
  const text = c?.op === "equals" ? textOf(c.value) : c?.op === "in" ? c.values.join(", ") : "";
  return (
    <div className="grid gap-2 sm:grid-cols-[1fr_9rem_1fr]">
      <Input
        aria-label={`${label}: event field`}
        placeholder="properties.plan"
        disabled={disabled || !c}
        value={c?.path ?? ""}
        onChange={(e) => c && set(e.target.value, op, text)}
        className="font-mono text-[13px]"
      />
      <Select value={op} disabled={disabled} onValueChange={(v) => set(c?.path ?? "properties.", v, text)}>
        <SelectTrigger aria-label={`${label}: test`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="always">Always</SelectItem>
          {Object.entries(OPS).map(([k, v]) => (
            <SelectItem key={k} value={k}>
              {v}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {(op === "equals" || op === "in") && (
        <Input
          aria-label={`${label}: value`}
          placeholder={op === "in" ? "pro, team" : "pro"}
          disabled={disabled}
          value={text}
          onChange={(e) => set(c!.path, op, e.target.value)}
        />
      )}
    </div>
  );
}

// D21: the closed override shape, per event. Saved into the draft, checked on save (B138).
function Overrides({ event, rule, edit, save }: { event: string; rule: Rule; edit: boolean; save: (r: Rule) => void }) {
  const [open, setOpen] = useState(false);
  const [when, setWhen] = useState<Condition | undefined>(rule.when);
  const [fields, setFields] = useState<FieldRule[]>(rule.fields ?? []);
  const [pick, setPick] = useState<Record<number, { op: Transform["op"]; param: string }>>({});
  const count = (rule.fields?.length ?? 0) + (rule.when ? 1 : 0);
  const change = (i: number, fn: (f: FieldRule) => FieldRule) =>
    setFields((fs) => fs.map((f, j) => (j === i ? fn(f) : f)));
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setWhen(rule.when);
          setFields(rule.fields ?? []);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={`Overrides for ${event}`}>
          {count ? `Overrides (${count})` : "Overrides"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Overrides for {event}</DialogTitle>
          <DialogDescription>
            Change what the default mapping sends. Field rules shape the server payload, before personal fields are
            hashed. Preview shows the result before you publish.
          </DialogDescription>
        </DialogHeader>
        <section className="grid gap-2">
          <h3 className="font-medium">Send only when</h3>
          <ConditionEditor label="Send only when" c={when} onChange={setWhen} disabled={!edit} />
        </section>
        <section className="grid gap-4">
          <h3 className="font-medium">Field rules</h3>
          {fields.length === 0 && (
            <p className="text-sm text-muted-foreground">None. The module&apos;s default mapping is sent as it is.</p>
          )}
          {fields.map((f, i) => (
            <fieldset key={i} className="grid gap-2 rounded-md border p-3" aria-label={`Field rule ${i + 1}`}>
              <div className="grid gap-2 sm:grid-cols-[1fr_8rem_1fr]">
                <Input
                  aria-label={`Rule ${i + 1}: vendor field`}
                  placeholder="custom_data.value"
                  disabled={!edit}
                  value={f.to}
                  onChange={(e) => change(i, (x) => ({ ...x, to: e.target.value }))}
                  className="font-mono text-[13px]"
                />
                <Select
                  value={f.from !== undefined ? "from" : "value"}
                  disabled={!edit}
                  onValueChange={(v) =>
                    change(i, ({ from: _f, value: _v, ...x }) =>
                      v === "from" ? { ...x, from: "properties." } : { ...x, value: "" },
                    )
                  }
                >
                  <SelectTrigger aria-label={`Rule ${i + 1}: source`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="from">from field</SelectItem>
                    <SelectItem value="value">set to</SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  aria-label={`Rule ${i + 1}: ${f.from !== undefined ? "event field" : "value"}`}
                  placeholder={f.from !== undefined ? "properties.total" : "EUR"}
                  disabled={!edit}
                  value={f.from ?? textOf(f.value)}
                  onChange={(e) =>
                    change(i, (x) =>
                      x.from !== undefined ? { ...x, from: e.target.value } : { ...x, value: scalarOf(e.target.value) },
                    )
                  }
                  className="font-mono text-[13px]"
                />
              </div>
              <ul className="flex flex-wrap gap-2 text-sm">
                {(f.transforms ?? []).map((t, j) => (
                  <li key={j} className="flex items-center gap-1 rounded bg-muted px-2 py-0.5">
                    {transformText(t)}
                    {edit && (
                      <button
                        type="button"
                        className="text-muted-foreground"
                        aria-label={`Remove ${transformText(t)}`}
                        onClick={() =>
                          change(i, (x) => ({ ...x, transforms: x.transforms!.filter((_, k) => k !== j) }))
                        }
                      >
                        ×
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {edit && (
                <div className="flex flex-wrap gap-2">
                  <Select
                    value={pick[i]?.op ?? ""}
                    onValueChange={(v) => setPick((p) => ({ ...p, [i]: { op: v as Transform["op"], param: "" } }))}
                  >
                    <SelectTrigger size="sm" className="w-56" aria-label={`Rule ${i + 1}: transform`}>
                      <SelectValue placeholder="Add a transform" />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(TRANSFORMS).map(([k, t]) => (
                        <SelectItem key={k} value={k}>
                          {t.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {pick[i] && TRANSFORMS[pick[i].op].param && (
                    <Input
                      aria-label={`Rule ${i + 1}: transform value`}
                      className="h-8 w-28"
                      value={pick[i].param}
                      onChange={(e) => setPick((p) => ({ ...p, [i]: { ...p[i]!, param: e.target.value } }))}
                    />
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!pick[i]}
                    onClick={() => {
                      const p = pick[i]!;
                      change(i, (x) => ({ ...x, transforms: [...(x.transforms ?? []), transformOf(p.op, p.param)] }));
                      setPick(({ [i]: _, ...rest }) => rest);
                    }}
                  >
                    Add
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="ml-auto"
                    onClick={() => setFields((fs) => fs.filter((_, j) => j !== i))}
                  >
                    Remove rule
                  </Button>
                </div>
              )}
              <ConditionEditor
                label={`Rule ${i + 1}: only when`}
                c={f.when}
                disabled={!edit}
                onChange={(c) => change(i, ({ when: _w, ...x }) => (c ? { ...x, when: c } : x))}
              />
            </fieldset>
          ))}
          {edit && (
            <Button
              type="button"
              variant="outline"
              className="justify-self-start"
              onClick={() => setFields((fs) => [...fs, { to: "", from: "properties." }])}
            >
              Add field rule
            </Button>
          )}
        </section>
        {edit && (
          <DialogFooter>
            <Button
              onClick={() => {
                const { when: _w, fields: _f, ...rest } = rule;
                save({ ...rest, ...(when && { when }), ...(fields.length && { fields }) });
                setOpen(false);
              }}
            >
              Save to draft
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

type WarehouseHealth = {
  newestHour: string | null;
  waiting: number;
  failed: number;
  loaded: { events: number; erased: number; blocked: number; noConsent: number };
  lastError: string | null;
};

// B115: the audiences synced here, with what the vendor last reported.
function SyncedAudiences({ name }: { name: string }) {
  const { path } = useWorkspace();
  const list = useQuery({
    queryKey: ["audiences", path],
    queryFn: () => get<{ audiences: AudienceStatus[] }>(`${path}/audiences`).then((r) => r.audiences),
    refetchInterval: 30_000,
  });
  const here = (list.data ?? []).flatMap((a) =>
    a.destinations.filter((d) => d.destination === name).map((d) => ({ a, d })),
  );
  return (
    <section aria-labelledby="synced">
      <h2 id="synced" className="text-xl font-semibold">
        Audiences
      </h2>
      <p className="mt-1 max-w-2xl text-muted-foreground">
        Members who granted this destination's purposes, matched by the email, phone or user ID the tool takes. Pick
        audiences for it on the{" "}
        <Link to="../../audiences" relative="path" className="underline underline-offset-4">
          Audiences
        </Link>{" "}
        page.
      </p>
      {here.length === 0 ? (
        <p className="mt-4 text-muted-foreground">No published audience syncs here yet.</p>
      ) : (
        <ul className="mt-4 grid gap-3">
          {here.map(({ a, d }) => (
            <li key={a.key}>
              <SyncLine name={a.name} d={d} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// One audience at one destination: the vendor's own words and figures, and when it last synced.
export function SyncLine({ name, d }: { name: string; d: AudienceStatus["destinations"][number] }) {
  return (
    <div className="rounded-md border px-4 py-3">
      <p className="font-medium">{name}</p>
      {d.lastError ? (
        <p role="alert" className="mt-1 text-sm text-fault">
          {d.lastError}
        </p>
      ) : null}
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Vendor says</dt>
        <dd>
          {d.vendor
            ? [
                d.vendor.status,
                d.vendor.size && `about ${d.vendor.size} people`,
                d.vendor.matchRate && `${d.vendor.matchRate} matched`,
                skipped(d.vendor.detail) && `${skipped(d.vendor.detail)} not added, as the tool does not have them yet`,
              ]
                .filter(Boolean)
                .join(", ")
            : "Nothing yet"}
        </dd>
        <dt className="text-muted-foreground">Last synced</dt>
        <dd>{d.lastSyncAt ? new Date(d.lastSyncAt).toLocaleString() : "Not yet"}</dd>
      </dl>
    </div>
  );
}

// D29: people an engagement tool did not have, which a sync never adds.
const skipped = (detail: unknown) =>
  detail && typeof detail === "object" && "skipped" in detail ? Number(detail.skipped) : 0;

// B106: what the warehouse has loaded, and loading hours again.
function WarehouseLoads({ name, edit }: { name: string; edit: boolean }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const health = useQuery({
    queryKey: ["warehouse", path, name],
    queryFn: () => get<WarehouseHealth>(`${path}/destinations/${name}/warehouse`),
    refetchInterval: 30_000,
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  async function reload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const at = (k: string) => new Date(String(f.get(k))).toISOString();
    setBusy(true);
    try {
      const r = await call<{ files: number }>("POST", `${path}/destinations/${name}/warehouse/reload`, {
        from: at("from"),
        to: at("to"),
      });
      toast.success(
        r.files
          ? `Loading ${r.files} files again. Rows already there stay once.`
          : "Nothing was loaded in those hours yet. Older hours are listed on the next run.",
      );
      await qc.invalidateQueries({ queryKey: ["warehouse", path, name] });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  const h = health.data;
  const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  // The end of this hour, so the hour still loading is in.
  const now = new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000);
  return (
    <section aria-labelledby="wh-loading" className="grid gap-6">
      <div>
        <h2 id="wh-loading" className="mb-1 font-semibold">
          Loading
        </h2>
        <p className="text-muted-foreground text-sm">
          Every event a visitor allowed goes in about a minute after it arrives. People follow within 15 minutes of a
          change.
        </p>
      </div>
      {!h ? (
        <p className="text-sm">
          {health.isLoading ? "Loading." : "Nothing loaded yet. The first load starts within a minute of publishing."}
        </p>
      ) : (
        <dl className="grid grid-cols-2 gap-x-8 gap-y-3 text-sm sm:grid-cols-3">
          {(
            [
              ["Events in it", count(h.loaded.events)],
              ["Up to", h.newestHour ? when(h.newestHour) : "Nothing yet"],
              ["Hours still to load", h.waiting],
              ["Hours that failed", h.failed],
              ["Held back by your list or consent", h.loaded.blocked + h.loaded.noConsent],
              ["Left out, as the person was erased", h.loaded.erased],
            ] as [string, string | number][]
          )
            .filter(([, v]) => v !== 0)
            .map(([k, v]) => (
              <div key={k}>
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="font-medium">{typeof v === "number" ? count(v) : v}</dd>
              </div>
            ))}
          {h.lastError && (
            <div className="col-span-full">
              <dt className="text-muted-foreground">Last error</dt>
              <dd className="font-mono text-[13px] break-words">{h.lastError}</dd>
            </div>
          )}
        </dl>
      )}
      {edit && (
        <form onSubmit={reload} className="grid gap-3">
          <h3 className="font-medium">Load hours again</h3>
          <p className="text-muted-foreground text-sm">
            For when something was missed. Nothing is ever in it twice, and erased people stay out.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid gap-1">
              <Label htmlFor="wh-from">From</Label>
              <Input
                id="wh-from"
                name="from"
                type="datetime-local"
                required
                defaultValue={local(new Date(now.getTime() - 24 * 3_600_000))}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="wh-to">To</Label>
              <Input id="wh-to" name="to" type="datetime-local" required defaultValue={local(now)} />
            </div>
            <Button type="submit" disabled={busy}>
              Load again
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
