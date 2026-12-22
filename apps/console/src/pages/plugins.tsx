import { useRef, useState, type FormEvent } from "react";
import { Navigate } from "react-router";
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
import { Bare } from "@/app/bare";
import { ApiFailure, call } from "@/lib/api";
import { showError, useMe } from "@/lib/workspace";

type Declared = { kind: "destination" | "source"; name: string; title: string; hosts: string[]; purposes: string[]; browser?: string };
type Inspected = { package: string; version: string; integrity: string; manifest: { modules: Declared[] } };
type Installed = { package: string; version: string; integrity: string; modules: { modules: Declared[] }; browser: boolean; installedBy: string; installedAt: string; status: "loaded" | "refused" | "loading"; reason?: string };

const STATUS: Record<Installed["status"], string> = { loaded: "Working", refused: "Not working", loading: "Loading" };

// D30, B201: npm packages that add destinations and sources to every workspace. What each
// declares is shown before install, as a plugin runs inside Fluxwren.
export function Plugins() {
  const me = useMe();
  const qc = useQueryClient();
  // B235: a change loads in seconds, so the list looks again until nothing is loading.
  const list = useQuery({
    queryKey: ["plugins"],
    queryFn: () => call<{ plugins: Installed[] }>("GET", "/plugins").then((r) => r.plugins),
    enabled: !!me.data?.instanceAdmin,
    refetchInterval: (q) => (q.state.data?.some((p) => p.status === "loading") ? 2_000 : false),
  });
  const [seen, setSeen] = useState<{ plugin: Inspected; taken?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  if (me.error instanceof ApiFailure && me.error.status === 401) return <Navigate to="/sign-in" replace />;
  if (!me.data) return null;
  if (!me.data.instanceAdmin) return <Navigate to="/" replace />;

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
  const inspect = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void act(async () => setSeen(await call("POST", "/plugins/inspect", { package: f.get("package"), version: f.get("version") })));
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
                  description="Its tools leave every workspace. One a workspace still uses can't be removed."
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
        <section className="mt-4 grid gap-4 rounded-xl border-2 border-ring/40 bg-card p-5" aria-labelledby="seen">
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
