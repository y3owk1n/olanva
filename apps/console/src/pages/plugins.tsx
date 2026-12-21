import { useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Confirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Account } from "@/app/account";
import { Wordmark } from "@/app/brand";
import { ApiFailure, call } from "@/lib/api";
import { showError, useMe } from "@/lib/workspace";

type Declared = { kind: "destination" | "source"; name: string; title: string; hosts: string[]; purposes: string[]; browser?: string };
type Inspected = { package: string; version: string; integrity: string; manifest: { modules: Declared[] } };
type Installed = { package: string; version: string; integrity: string; modules: { modules: Declared[] }; browser: boolean; installedBy: string; installedAt: string; status: "loaded" | "refused" | "restart"; reason?: string };

const STATUS: Record<Installed["status"], string> = { loaded: "Loaded", refused: "Not loaded", restart: "Loads when Fluxwren next restarts" };

// D30, B201: npm packages that add destinations and sources to every workspace. What each
// declares is shown before install, as a plugin runs inside Fluxwren.
export function Plugins() {
  const me = useMe();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["plugins"], queryFn: () => call<{ plugins: Installed[] }>("GET", "/plugins").then((r) => r.plugins), enabled: !!me.data?.instanceAdmin });
  const [seen, setSeen] = useState<{ plugin: Inspected; taken?: string } | null>(null);
  const [busy, setBusy] = useState(false);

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
    <main className="mx-auto max-w-2xl px-6 py-16">
      <div className="flex items-start justify-between gap-6">
        <Link to="/" aria-label="Workspaces">
          <Wordmark className="text-2xl" />
        </Link>
        <Account email={me.data.email} />
      </div>
      <h1 className="mt-12 text-3xl font-semibold tracking-tight">Plugins</h1>
      <p className="mt-3 text-muted-foreground">
        Destinations and sources from npm, for every workspace. A plugin runs as part of Fluxwren and sees the data its modules are given, so install only code you trust. Changes load when the api, ingest and worker next restart.
      </p>

      {list.data?.length ? (
        <ul className="mt-8 divide-y border-y">
          {list.data.map((p) => (
            <li key={p.package} className="grid gap-3 py-5">
              <div className="flex items-baseline justify-between gap-4">
                <span className="font-mono text-[15px]">
                  {p.package}@{p.version}
                </span>
                <span className={p.status === "refused" ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>{STATUS[p.status]}</span>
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
                  description="Every workspace loses its tools at the next restart."
                  action="Remove"
                  onConfirm={() => void act(async () => toast.success((await call<{ message: string }>("DELETE", `/plugins?package=${encodeURIComponent(p.package)}`)).message))}
                >
                  <Button variant="ghost" disabled={busy}>
                    Remove
                  </Button>
                </Confirm>
              </div>
              <p className="text-xs text-muted-foreground">
                Installed by {p.installedBy}. Pinned to {p.integrity.slice(0, 20)}…
              </p>
            </li>
          ))}
        </ul>
      ) : (
        list.data && <p className="mt-8 text-muted-foreground">No plugins yet. Look one up by its npm name to see what it would do.</p>
      )}

      <h2 className="mt-12 text-xl font-semibold">Add a plugin</h2>
      <form onSubmit={inspect} className="mt-4 grid gap-3 sm:grid-cols-[1fr_8rem_auto]">
        <Input name="package" placeholder="npm package, such as fluxwren-acme" aria-label="npm package" required maxLength={214} />
        <Input name="version" placeholder="1.2.3" aria-label="Exact version" required maxLength={64} />
        <Button type="submit" variant="outline" disabled={busy}>
          Look it up
        </Button>
      </form>

      {seen && (
        <section className="mt-6 grid gap-4 rounded-md border p-5" aria-labelledby="seen">
          <h3 id="seen" className="font-mono text-[15px]">
            {seen.plugin.package}@{seen.plugin.version}
          </h3>
          <Modules modules={seen.plugin.manifest.modules} />
          {seen.taken ? (
            <p className="text-sm text-destructive">{seen.taken}</p>
          ) : (
            <div className="flex gap-3">
              <Button
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    const r = await call<{ message: string }>("POST", "/plugins", { package: seen.plugin.package, version: seen.plugin.version, integrity: seen.plugin.integrity });
                    toast.success(r.message);
                    setSeen(null);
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
    </main>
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
          <dd className="text-muted-foreground">Calls {m.hosts.length ? m.hosts.join(", ") : "no hosts"}.</dd>
          <dd className="text-muted-foreground">Needs {m.purposes.length ? `consent for ${m.purposes.join(", ")}` : "no consent purpose"}.</dd>
          {m.browser && <dd className="text-muted-foreground">Has a browser part, which stays off your sites until you switch it on.</dd>}
        </div>
      ))}
    </dl>
  );
}
