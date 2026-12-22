import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Globe, Download, Inbox, Send, ShieldCheck, SquarePen, TriangleAlert, UserRound, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { Confirm } from "@/components/confirm";
import { CopyButton } from "@/components/copy-button";
import { TIER, TierBadge } from "@/components/tier-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { call, mayUse, type Declared, type InstalledPlugin, type Workspace } from "@/lib/api";
import { when } from "@/lib/format";
import { addLink, fileUrl, openLink } from "@/lib/plugin-file";
import { can, showError } from "@/lib/workspace";
import { Port, type Tool } from "./tools";

type Target = { tool: Tool; package?: undefined } | { tool?: undefined; package: string };
type Shown = { target: Target; admin: boolean; workspaces: Workspace[]; plugins: InstalledPlugin[]; everywhere: { id: string; name: string }[]; onClose: () => void };

const newer = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true }) > 0;
const names = (list: string[]) => new Intl.ListFormat("en").format(list);

// Everything about one tool: setting it up, who uses it, and for an admin its plugin.
// everywhere: every workspace on the instance, for an admin to choose from (B245).
export function ToolSheet({ open, target, ...props }: { open: boolean; target: Target | undefined } & Omit<Shown, "target">) {
  return (
    <Sheet open={open} onOpenChange={(o) => !o && props.onClose()}>
      <SheetContent className="w-full gap-0 overflow-y-auto ease-out data-[state=closed]:duration-200 data-[state=open]:duration-300 sm:max-w-md">
        {target && <Body key={target.tool?.package ?? target.tool?.id ?? target.package} {...props} target={target} />}
      </SheetContent>
    </Sheet>
  );
}

function Body({ target, admin, workspaces, plugins, everywhere, onClose }: Shown) {
  const qc = useQueryClient();
  const { tool } = target;
  const pkg = tool ? tool.package : target.package;
  const plugin = plugins.find((p) => p.package === pkg);
  const [busy, setBusy] = useState(false);
  // Installed or updated from this panel, so finishing gets its moment.
  const [fresh, setFresh] = useState(false);
  // Asked before its script goes on the sites (B201).
  const [warning, setWarning] = useState(false);
  // What the listed file does. For an installed one, only when the index has a newer version.
  const link = plugin ? (plugin.latest && newer(plugin.latest.version, plugin.version) ? plugin.latest.url : undefined) : tool?.listed?.latest?.url;
  const seen = useQuery({ queryKey: ["plugin-link", link], queryFn: () => openLink(link!), enabled: admin && !!link, retry: false, staleTime: 60_000 });
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["plugins"] });
      await qc.invalidateQueries({ queryKey: ["catalogue"] });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };
  const install = () =>
    act(async () => {
      await addLink(link!, seen.data!);
      setFresh(true);
    });

  const title = tool?.title ?? (seen.data ? names(seen.data.plugin.manifest.modules.map((m) => m.title)) : target.package!);
  const ready = tool?.state === "ready" && plugin?.status !== "loading";
  // The user's workspaces that may use it.
  const on = tool ? workspaces.filter((w) => [tool.sends, tool.brings].some((t) => t && mayUse(t, w.id))) : [];
  const update = plugin && seen.data ? seen.data.plugin : undefined;
  const allow = (what: { browser: boolean } | { personal: boolean }) => void act(async () => toast.success((await call<{ message: string }>("PATCH", "/plugins", { package: plugin!.package, ...what })).message));

  return (
    <>
      <SheetHeader className="gap-1 px-6 pt-7 pb-5">
        <SheetTitle className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pr-8 text-2xl tracking-[-0.015em]">
          {title}
          {pkg && <TierBadge tier={tool?.tier ?? null} />}
        </SheetTitle>
        <SheetDescription className="text-base">{plugin?.kind === "tool" ? "A tool with no code in it" : (tool?.about ?? "A plugin added from a file.")}</SheetDescription>
      </SheetHeader>

      <div className="grid gap-7 px-6 pb-10">
        {plugin?.status === "loading" ? (
          <p role="status" className="flex items-center gap-3 rounded-lg bg-secondary px-4 py-3.5 font-medium">
            <Spinner /> Getting it ready. This takes a few seconds.
          </p>
        ) : plugin && tool?.state === "stopped" ? (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertTitle>It has stopped</AlertTitle>
            <AlertDescription>
              <p>{plugin.reason ?? "It didn't load."}</p>
              <p>New events for it wait for up to a day.{update ? " A newer version is out, which may fix it." : ""}</p>
            </AlertDescription>
          </Alert>
        ) : tool?.state === "stopped" ? (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertTitle>It has stopped</AlertTitle>
            <AlertDescription>New events for it wait for up to a day. An admin can see why here.</AlertDescription>
          </Alert>
        ) : null}

        {ready && tool && (
          <div className="grid gap-4">
            {fresh && (
              <p role="status" className="flex items-center gap-3 font-medium">
                <span className="grid size-8 shrink-0 animate-pop place-items-center rounded-full bg-flow text-white">
                  <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M5 12.5l4.5 4.5L19 7" pathLength={1} strokeDasharray="1" className="animate-draw" />
                  </svg>
                </span>
                {plugin?.workspaces ? "Ready to use." : "Ready in every workspace. Set it up to start."}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {tool.sends && <SetUp label={tool.brings ? "Send events to it" : "Set up"} options={workspaces.filter((w) => can(w, "edit") && mayUse(tool.sends!, w.id))} to={(w) => `/w/${w.id}/destinations?add=${tool.sends!.name}`} />}
              {tool.brings && <SetUp label={tool.sends ? "Bring its records in" : "Set up"} secondary={!!tool.sends} options={workspaces.filter((w) => can(w, "manage") && mayUse(tool.brings!, w.id))} to={(w) => `/w/${w.id}/sources?add=${tool.brings!.name}`} />}
            </div>
            {!on.length && !admin && (
              <div className="grid gap-3">
                <p>An admin turns it on for your workspace first.</p>
                <div className="-ml-2">
                  <CopyButton value={`Could you turn on ${title} for ${names(workspaces.map((w) => w.name))}? ${location.origin}/tools?tool=${tool.id}`} label="Copy a request for an admin" text="Copy request" />
                </div>
              </div>
            )}
            {!on.length && admin && <p className="text-sm text-muted-foreground">None of your workspaces may use it. Turn one on below.</p>}
            {on.length > 0 && !on.some((w) => can(w, tool.sends ? "edit" : "manage")) && <p className="text-sm text-muted-foreground">Ask {tool.sends ? "a marketer or owner" : "an owner"} of your workspace to set it up.</p>}
          </div>
        )}

        {/* Not installed: what it says it does, then the choice. */}
        {!plugin && pkg && !ready && tool?.state !== "stopped" && (
          admin ? (
            seen.error ? (
              <Alert variant="destructive">
                <TriangleAlert />
                <AlertTitle>It can&apos;t be installed</AlertTitle>
                <AlertDescription>{(seen.error as Error).message}</AlertDescription>
              </Alert>
            ) : !seen.data ? (
              <div className="grid gap-3" aria-label="Looking it up">
                <Skeleton className="h-5 w-3/4" />
                <Skeleton className="h-5 w-2/3" />
                <Skeleton className="mt-2 h-9 w-24" />
              </div>
            ) : (
              <>
                <Section title="It asks to">
                  <Does modules={seen.data.plugin.manifest.modules} />
                </Section>
                {seen.data.taken ? (
                  <Alert variant="destructive">
                    <TriangleAlert />
                    <AlertDescription>{seen.data.taken}</AlertDescription>
                  </Alert>
                ) : (
                  <div className="grid gap-4">
                    <p className="text-sm">
                      <span className="font-medium">{TIER[tool?.tier ?? "unlisted"].says}</span> It runs sealed off, so on your server it can do only this.
                      {tool?.listed ? ` What it does with the data it gets is up to ${tool.listed.owner}.` : " What it does with the data it gets is up to who made it."}
                    </p>
                    <div>
                      <Button disabled={busy} onClick={() => void install()}>
                        {busy && <Spinner />} Allow and install
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )
          ) : (
            <div className="grid gap-4">
              <p>An admin installs it once, for every workspace. Send them a request with everything they need.</p>
              <div className="-ml-2">
                <CopyButton value={`Could you add ${title} to Olanva? We'd like to use it. You can see what it does and install it here: ${location.origin}/tools?package=${encodeURIComponent(pkg)}`} label="Copy a request for an admin" text="Copy request" />
              </div>
            </div>
          )
        )}

        {/* A plugin's own part is below. A built-in says what setting it up takes. */}
        {ready && tool && !plugin && <Needs tool={tool} />}

        {!!tool?.uses.length && (
          <Section title="Used by">
            <ul className="divide-y rounded-lg border bg-card">
              {tool.uses.map((u) => (
                <li key={u.to}>
                  <Link to={u.to} className="group flex items-center gap-3 py-3 pr-4 outline-none hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/50">
                    <Port tool={tool} />
                    <span className="flex-1 truncate font-medium">{u.ws.name}</span>
                    <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {plugin && plugin.status !== "loading" && (
          <>
            {update && (
              <Section title={`Version ${update.version} is out`}>
                <p className="mb-3 text-sm text-muted-foreground">You have {plugin.version}. {more(update.manifest.modules, plugin.modules.modules) ? "The new one asks for more:" : "The new one asks for nothing more."}</p>
                {more(update.manifest.modules, plugin.modules.modules) && (
                  <div className="mb-4">
                    <Does modules={update.manifest.modules} before={plugin.modules.modules} />
                  </div>
                )}
                <Button variant="outline" disabled={busy} onClick={() => void install()}>
                  {busy && <Spinner />} {more(update.manifest.modules, plugin.modules.modules) ? "Allow and update" : "Update"}
                </Button>
              </Section>
            )}
            {plugin.kind === "tool" && (
              <div className="flex flex-wrap gap-2">
                <Button asChild variant="outline">
                  <Link to={`/tools/make?edit=${encodeURIComponent(plugin.package)}`}>
                    <SquarePen /> Change it
                  </Link>
                </Button>
                <Button asChild variant="outline">
                  <a href={fileUrl(plugin.package)} download>
                    <Download /> Save its file
                  </a>
                </Button>
              </div>
            )}
            <Section title="What it may do">
              <Does modules={plugin.modules.modules} without={["personal", "browser"]} />
              {plugin.modules.modules.some((m) => m.personal) && (
                <div className="mt-4 flex items-start justify-between gap-4 rounded-lg border bg-card px-4 py-3">
                  <div>
                    <Label htmlFor="personal">See personal details</Label>
                    <p className="mt-1 text-sm text-muted-foreground">Email, phone, name and address. Off, they are taken out of what it gets.</p>
                  </div>
                  <Switch id="personal" checked={plugin.personal} disabled={busy} onCheckedChange={(on) => allow({ personal: on })} />
                </div>
              )}
              {plugin.modules.modules.some((m) => m.browser) && (
                <div className="mt-4 flex items-start justify-between gap-4 rounded-lg border bg-card px-4 py-3">
                  <div>
                    <Label htmlFor="on-sites">Run on your sites</Label>
                    <p className="mt-1 text-sm text-muted-foreground">Its script loads for your visitors. Off, it works from the server only.</p>
                  </div>
                  <Switch id="on-sites" checked={plugin.browser} disabled={busy} onCheckedChange={(on) => (on ? setWarning(true) : allow({ browser: false }))} />
                  <Confirm
                    open={warning}
                    onOpenChange={setWarning}
                    title={`Run ${title} on your sites?`}
                    description="Olanva can't seal off a script on a page. It can read everything there, including what visitors type, and send it anywhere. Turn it on only if you trust who made it. A new version turns it off again."
                    action="Run it"
                    onConfirm={() => allow({ browser: true })}
                  />
                </div>
              )}
            </Section>
            <Section title="Who can use it">
              <Choose plugin={plugin} everywhere={everywhere} busy={busy} onChoose={(ids) => void act(() => call("PUT", "/plugins/workspaces", { package: plugin.package, workspaces: ids }))} />
            </Section>
            <Section title="Remove it">
              {plugin.usedBy.length > 0 ? (
                <p className="text-sm text-muted-foreground">{names(plugin.usedBy.map((u) => u.name))} {plugin.usedBy.length === 1 ? "uses" : "use"} it. Remove and publish it there first.</p>
              ) : (
                <>
                  <p className="mb-3 text-sm text-muted-foreground">No workspace uses it.</p>
                  <Confirm
                    title={`Remove ${title}?`}
                    description="Its saved keys are deleted, and events still waiting for it won't be sent. What it already sent stays in the tool, so delete people there too."
                    action="Remove"
                    onConfirm={() =>
                      void act(async () => {
                        toast.success((await call<{ message: string }>("DELETE", `/plugins?package=${encodeURIComponent(plugin.package)}`)).message);
                        onClose();
                      })
                    }
                  >
                    <Button variant="outline" disabled={busy} className="hover:text-destructive">
                      Remove
                    </Button>
                  </Confirm>
                </>
              )}
            </Section>
            <Collapsible>
              <CollapsibleTrigger className="group flex items-center gap-1.5 rounded-sm text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
                Details <ChevronDown className="size-4 transition-transform duration-150 ease-out group-data-[state=open]:rotate-180" />
              </CollapsibleTrigger>
              <CollapsibleContent>
                <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1.5 text-sm [&_dt]:text-muted-foreground">
                  <dt>Name</dt>
                  <dd className="font-mono break-all">{plugin.package}</dd>
                  <dt>Version</dt>
                  <dd>{plugin.version}</dd>
                  <dt>Added</dt>
                  <dd>
                    {when(plugin.installedAt)} by {plugin.installedBy}
                  </dd>
                  <dt>Fingerprint</dt>
                  <dd className="font-mono text-xs break-all">{plugin.integrity}</dd>
                </dl>
              </CollapsibleContent>
            </Collapsible>
          </>
        )}
      </div>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 font-semibold">{title}</h3>
      {children}
    </section>
  );
}

// B245: every workspace, or the ones ticked. One that uses it stays ticked.
function Choose({ plugin, everywhere, busy, onChoose }: { plugin: InstalledPlugin; everywhere: { id: string; name: string }[]; busy: boolean; onChoose: (ids: string[] | null) => void }) {
  const chosen = plugin.workspaces;
  return (
    <div className="rounded-lg border bg-card">
      <div className="flex items-center justify-between gap-4 px-4 py-3">
        <Label htmlFor="everyone">Every workspace</Label>
        <Switch id="everyone" checked={!chosen} disabled={busy} onCheckedChange={(all) => onChoose(all ? null : everywhere.map((w) => w.id))} />
      </div>
      {chosen && (
        <div className="animate-in border-t px-4 py-3 duration-200 ease-out fade-in">
          <ul className="grid max-h-64 gap-3 overflow-y-auto" aria-label="Workspaces that can use it">
            {everywhere.map((w) => {
              const uses = plugin.usedBy.some((u) => u.id === w.id);
              return (
                <li key={w.id} className="flex items-center gap-3">
                  <Checkbox id={`may-${w.id}`} checked={chosen.includes(w.id)} disabled={busy || uses} onCheckedChange={(yes) => onChoose(yes ? [...chosen, w.id] : chosen.filter((id) => id !== w.id))} />
                  <Label htmlFor={`may-${w.id}`} className="min-w-0 flex-1 truncate font-normal">
                    {w.name}
                  </Label>
                  {uses && <span className="text-xs text-muted-foreground">Uses it</span>}
                </li>
              );
            })}
          </ul>
          <p className="mt-3 text-xs text-muted-foreground">A new workspace starts without it.</p>
        </div>
      )}
    </div>
  );
}

// What to have at hand, from the same steps the setup form shows.
function Needs({ tool }: { tool: Tool }) {
  const purposes = tool.sends?.purposes ?? [];
  const parts = [
    { title: tool.brings && tool.sends ? "To send events to it" : "What you'll need", steps: tool.sends?.guide ?? [] },
    { title: tool.brings && tool.sends ? "To bring its records in" : "What you'll need", steps: tool.brings?.guide ?? [] },
  ].filter((p) => p.steps.length);
  if (!parts.length && !purposes.length) return null;
  return (
    <>
      {parts.map((p) => (
        <Section key={p.title} title={p.title}>
          <ol className="grid list-decimal gap-2 pl-5 text-sm text-muted-foreground marker:text-foreground">
            {p.steps.map((s) => (
              <li key={s} className="pl-1">
                {s}
              </li>
            ))}
          </ol>
        </Section>
      ))}
      {purposes.length > 0 && (
        <p className="flex items-start gap-3 text-sm">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          Only gets visitors who allow {names([...purposes])}.
        </p>
      )}
    </>
  );
}

// One workspace goes straight there. With several, they pick.
function SetUp({ label, options, to, secondary = false }: { label: string; options: Workspace[]; to: (w: Workspace) => string; secondary?: boolean }) {
  if (options.length === 0) return null;
  const variant = secondary ? "outline" : "default";
  if (options.length === 1)
    return (
      <Button asChild variant={variant}>
        <Link to={to(options[0]!)}>{label}</Link>
      </Button>
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant={variant}>
          {label} <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-52">
        {options.map((w) => (
          <DropdownMenuItem key={w.id} asChild>
            <Link to={to(w)}>{w.name}</Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// B201, B287: what a tool asks to do, in words. key tells one version's asks from the next one's.
type Ask = { key: string; icon: LucideIcon; says: string };
function asks(m: Declared): Ask[] {
  const source = m.kind === "source";
  const where = [...m.hosts, ...(m.hostSettings?.length ? ["the address you give it"] : [])];
  return [
    ...(source ? [{ key: "source", icon: Inbox, says: "Bring data into Olanva" }] : []),
    ...(where.length ? [{ key: `hosts ${[...where].sort().join()}`, icon: Send, says: `${source ? "Read from" : "Send data to"} ${names(where)}` }] : source ? [] : [{ key: "hosts", icon: Send, says: "Send data nowhere outside Olanva" }]),
    ...(source ? [] : [m.personal ? { key: "personal", icon: UserRound, says: "See personal details, such as email, phone and name" } : { key: "impersonal", icon: UserRound, says: "Get no personal details" }]),
    ...(source ? [] : [{ key: `purposes ${m.purposes.join()}`, icon: ShieldCheck, says: m.purposes.length ? `Get only visitors who allow ${names(m.purposes)}` : "Get every visitor, whatever they allowed" }]),
    ...(m.browser ? [{ key: "browser", icon: Globe, says: "Run a script on your sites, once you turn that on" }] : []),
  ];
}
// What it asks for that the version before didn't.
function fresher(m: Declared, before: Declared[] | undefined): Set<string> {
  const had = before?.find((b) => b.kind === m.kind && b.name === m.name);
  if (!before) return new Set();
  if (!had) return new Set(asks(m).map((a) => a.key));
  const now = asks(m);
  const was = new Set(asks(had).map((a) => a.key));
  return new Set(
    now
      .filter((a) => !was.has(a.key) && a.key !== "impersonal")
      // Fewer places, or more consent, is not more to allow.
      .filter((a) => !a.key.startsWith("hosts") || m.hosts.some((h) => !had.hosts.includes(h)) || (m.hostSettings?.length ?? 0) > (had.hostSettings?.length ?? 0))
      .filter((a) => !a.key.startsWith("purposes") || had.purposes.some((x) => !m.purposes.includes(x)))
      .map((a) => a.key),
  );
}
const more = (now: Declared[], before: Declared[]) => now.some((m) => fresher(m, before).size > 0);

export function Does({ modules, before, without = [] }: { modules: Declared[]; before?: Declared[] | undefined; without?: string[] }) {
  return (
    <div className="grid gap-4">
      {modules.map((m) => {
        const fresh = fresher(m, before);
        return (
          <div key={`${m.kind}:${m.name}`}>
            {modules.length > 1 && <p className="mb-1.5 font-medium">{m.title}</p>}
            <ul className="grid gap-2 text-sm">
              {asks(m)
                .filter((a) => !without.includes(a.key))
                .map(({ key, icon: Icon, says }) => (
                  <li key={key} className="flex items-start gap-3">
                    <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span>{says}</span>
                    {fresh.has(key) && <Badge>New</Badge>}
                  </li>
                ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
