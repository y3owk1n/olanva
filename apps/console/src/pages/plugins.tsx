import { useEffect, useRef, useState, type FormEvent } from "react";
import { Navigate, useSearchParams } from "react-router";
import { Loader2, Puzzle, ShieldAlert, TriangleAlert } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Confirm } from "@/components/confirm";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { TierBadge } from "@/components/tier-badge";
import { Bare } from "@/app/bare";
import { ApiFailure, call, type Tier } from "@/lib/api";
import { showError, useMe } from "@/lib/workspace";

type Declared = { kind: "destination" | "source"; name: string; title: string; hosts: string[]; purposes: string[]; browser?: string };
type Inspected = { package: string; version: string; integrity: string; manifest: { modules: Declared[] } };
type Installed = { package: string; version: string; integrity: string; modules: { modules: Declared[] }; browser: boolean; installedBy: string; installedAt: string; tier: Tier | null; status: "loaded" | "refused" | "loading"; reason?: string };
// B239: a plugin the index lists that isn't installed yet.
type Entry = { package: string; title: string; description: string; owner: string; repo: string; tier: Tier };

const STATUS: Record<Installed["status"], string> = { loaded: "Working", refused: "Not working", loading: "Loading" };

// D30, B201: npm packages that add destinations and sources to every workspace. What each
// declares is shown before install, as a plugin runs inside Fluxwren.
export function Plugins() {
  const me = useMe();
  const qc = useQueryClient();
  // B235: a change loads in seconds, so the list looks again until nothing is loading.
  const page = useQuery({
    queryKey: ["plugins"],
    queryFn: () => call<{ plugins: Installed[]; index: Entry[] }>("GET", "/plugins"),
    enabled: !!me.data?.instanceAdmin,
    refetchInterval: (q) => (q.state.data?.plugins.some((p) => p.status === "loading") ? 2_000 : false),
  });
  const list = { data: page.data?.plugins };
  const [seen, setSeen] = useState<{ plugin: Inspected; taken?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const review = useRef<HTMLElement>(null);
  // Add destination sends an admin here with ?package= to review a listed plugin (B239).
  const [params, setParams] = useSearchParams();
  const asked = params.get("package");
  const admin = !!me.data?.instanceAdmin;
  const answered = useRef<string>(undefined);
  useEffect(() => {
    if (!asked || !admin || answered.current === asked) return;
    answered.current = asked;
    setParams({}, { replace: true });
    void lookUp(asked);
  }, [asked, admin]);
  useEffect(() => {
    if (seen) review.current?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
  }, [seen]);

  if (me.error instanceof ApiFailure && me.error.status === 401) return <Navigate to="/sign-in" replace />;
  if (!me.data) return null;
  if (!me.data.instanceAdmin) return <Navigate to="/" replace />;
  const listed = page.data?.index ?? [];

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["plugins"] });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };
  function lookUp(pkg: FormDataEntryValue | null, version?: FormDataEntryValue | null) {
    return act(async () => setSeen(await call("POST", "/plugins/inspect", { package: pkg, version: version ?? "" })));
  }
  const inspect = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void lookUp(f.get("package"), f.get("version"));
  };

  return (
    <Bare email={me.data.email} instanceAdmin title="Plugins" lede="Add tools Fluxwren doesn't include. A plugin is an npm package that adds destinations or sources to every workspace here.">
      <Alert className="mb-6">
        <ShieldAlert />
        <AlertDescription>A plugin runs with Fluxwren&apos;s own access to your data, and nothing holds it to what it says it does. Install only ones you trust, such as your own team&apos;s.</AlertDescription>
      </Alert>
      {list.data?.length ? (
        <ul className="divide-y rounded-xl border bg-card" aria-label="Plugins">
          {list.data.map((p) => (
            <li key={p.package} className="grid gap-3 p-5">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <span className="flex min-w-0 items-center gap-3">
                  <Puzzle className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate font-mono text-sm">
                    {p.package}@{p.version}
                  </span>
                  <TierBadge tier={p.tier} />
                </span>
                <Badge variant={p.status === "refused" ? "destructive" : "outline"}>
                  {p.status === "loading" && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />}
                  {STATUS[p.status]}
                </Badge>
              </div>
              {p.reason && <p className="text-sm text-destructive">{p.reason}</p>}
              <Modules modules={p.modules.modules} />
              <div className="flex items-center justify-between gap-4">
                {p.modules.modules.some((m) => m.browser) ? (
                  <div className="flex items-center gap-3">
                    <Switch
                      id={`browser-${p.package}`}
                      checked={p.browser}
                      disabled={busy}
                      onCheckedChange={(on) =>
                        act(async () => {
                          const r = await call<{ message: string }>("PATCH", "/plugins", { package: p.package, browser: on });
                          toast.success(r.message);
                        })
                      }
                    />
                    <Label htmlFor={`browser-${p.package}`}>Runs on your sites</Label>
                  </div>
                ) : (
                  <span className="text-sm text-muted-foreground">Server only</span>
                )}
                <Confirm
                  title={`Remove ${p.package}?`}
                  description="Its saved keys are deleted, and events still waiting for it won't be sent. What it already sent stays in the tool, so delete people there too. A plugin a workspace still uses can't be removed."
                  action="Remove"
                  onConfirm={() => void act(async () => toast.success((await call<{ message: string }>("DELETE", `/plugins?package=${encodeURIComponent(p.package)}`)).message))}
                >
                  <Button variant="ghost" disabled={busy}>
                    Remove
                  </Button>
                </Confirm>
              </div>
              <p className="text-xs text-muted-foreground">
                Installed by {p.installedBy}. Pinned to <span className="font-mono">{p.integrity.slice(0, 20)}…</span>
              </p>
            </li>
          ))}
        </ul>
      ) : (
        list.data && (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Puzzle />
              </EmptyMedia>
              <EmptyTitle>No plugins yet</EmptyTitle>
              <EmptyDescription>Look one up below. You see what it does before anything installs.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )
      )}

      {listed.length > 0 && (
        <section className="mt-8 grid gap-3" aria-labelledby="listed">
          <h2 id="listed" className="text-lg font-semibold">
            From the plugin index
          </h2>
          <ul className="divide-y rounded-xl border bg-card" aria-label="Listed plugins">
            {listed.map((e) => (
              <li key={e.package} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 p-5">
                <div className="grid min-w-0 flex-1 basis-64 gap-1">
                  <span className="flex items-center gap-2">
                    <span className="font-medium">{e.title}</span>
                    <TierBadge tier={e.tier} />
                  </span>
                  <span className="text-sm text-muted-foreground">{e.description}</span>
                  <a href={e.repo} target="_blank" rel="noreferrer" className="w-fit text-xs text-muted-foreground underline-offset-4 hover:underline">
                    By {e.owner}
                  </a>
                </div>
                <Button variant="outline" disabled={busy} onClick={() => void lookUp(e.package)} aria-label={`Review ${e.title}`}>
                  Review
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <form ref={form} onSubmit={inspect} className="mt-8 grid gap-4 rounded-xl border bg-card p-5" aria-labelledby="add-plugin">
        <h2 id="add-plugin" className="text-lg font-semibold">
          Add a plugin
        </h2>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
          <Field>
            <FieldLabel htmlFor="pkg">Package name</FieldLabel>
            <Input id="pkg" name="package" placeholder="fluxwren-acme" required maxLength={214} />
          </Field>
          <Field>
            <FieldLabel htmlFor="pkg-version">Version</FieldLabel>
            <Input id="pkg-version" name="version" placeholder="Latest" maxLength={64} />
          </Field>
        </div>
        <div>
          <Button type="submit" variant="outline" disabled={busy}>
            Look it up
          </Button>
        </div>
      </form>

      {seen && (
        <section ref={review} className="mt-4 grid scroll-mt-6 gap-4 rounded-xl border-2 border-ring/40 bg-card p-5" aria-labelledby="seen">
          <h3 id="seen" className="font-mono text-sm font-medium">
            {seen.plugin.package}@{seen.plugin.version}
          </h3>
          <Modules modules={seen.plugin.manifest.modules} />
          {seen.taken ? (
            <Alert variant="destructive">
              <TriangleAlert />
              <AlertDescription>{seen.taken}</AlertDescription>
            </Alert>
          ) : (
            <div className="flex gap-3">
              <Button
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    const r = await call<{ message: string }>("POST", "/plugins", { package: seen.plugin.package, version: seen.plugin.version, integrity: seen.plugin.integrity });
                    toast.success(r.message);
                    setSeen(null);
                    form.current?.reset();
                  })
                }
              >
                Install
              </Button>
              <Button variant="ghost" onClick={() => setSeen(null)}>
                Cancel
              </Button>
            </div>
          )}
        </section>
      )}
    </Bare>
  );
}

// What each module declares: the hosts it calls, the purposes it needs, and a browser part.
function Modules({ modules }: { modules: Declared[] }) {
  return (
    <dl className="grid gap-3 text-sm">
      {modules.map((m) => (
        <div key={`${m.kind}:${m.name}`}>
          <dt className="font-medium">
            {m.title} <span className="font-normal text-muted-foreground">({m.kind === "destination" ? "destination" : "source"})</span>
          </dt>
          <dd className="text-muted-foreground">{m.hosts.length ? `Says it sends data to ${m.hosts.join(", ")}` : "Says it sends data nowhere outside Fluxwren"}.</dd>
          <dd className="text-muted-foreground">{m.purposes.length ? `Only for visitors who allow ${m.purposes.join(", ")}` : "Needs no consent"}.</dd>
          {m.browser && <dd className="text-muted-foreground">Can also run on your sites, once you switch that on.</dd>}
        </div>
      ))}
    </dl>
  );
}
