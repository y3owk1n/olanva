import { useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Check, Circle, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PageHeader } from "@/app/shell";
import { call, get, type Checklist, type ChecklistItem, type Health } from "@/lib/api";
import { ago, count, when } from "@/lib/format";
import { can, Failed, showError, useWorkspace } from "@/lib/workspace";

const PLATFORMS = { auto: "Detect from the site", nextjs: "Next.js", vercel: "Vercel", netlify: "Netlify", cloudflare: "Cloudflare", nginx: "nginx", caddy: "Caddy" };

export function Home() {
  const { ws, path } = useWorkspace();
  const list = useQuery({ queryKey: ["checklist", path], queryFn: () => get<Checklist>(`${path}/checklist`), refetchInterval: 15_000 });
  const c = list.data;
  if (list.error) return <Failed error={list.error} retry={() => list.refetch()} />;
  if (!c) return null;

  // B174: once complete the checklist leaves the home screen. What stops being true comes back as a warning.
  if (c.complete) {
    const warnings = c.items.filter((i) => !i.ok);
    return (
      <>
        <PageHeader title={ws.name} lede="Setup is complete. Events reach every published destination." />
        {warnings.length > 0 && (
          <ul className="mb-10 grid gap-3" aria-label="Warnings">
            {warnings.map((i) => (
              <li key={i.id} className="flex gap-3 rounded-md border border-caution/40 bg-caution/8 px-4 py-3">
                <TriangleAlert className="mt-0.5 size-5 shrink-0 text-caution" aria-hidden />
                <div>
                  <p className="font-medium">{i.warning}</p>
                  <p className="text-sm text-muted-foreground">
                    {i.title}.{i.lastSeenAt && ` Last seen ${ago(i.lastSeenAt)}.`}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
        <Today />
      </>
    );
  }

  const half = (h: ChecklistItem["half"]) => c.items.filter((i) => i.half === h);
  return (
    <>
      <PageHeader title="Set up tracking" lede={`Each step ticks itself when Fluxwren sees it happen. Your main conversion is ${c.conversion}.`} />
      <div className="grid gap-12 lg:grid-cols-2">
        <section aria-labelledby="eng">
          <div className="mb-4 flex items-baseline justify-between gap-3">
            <h2 id="eng" className="text-xl font-semibold">
              On the site
            </h2>
            {can(ws, "edit") && <SendToEngineer />}
          </div>
          <Steps items={half("engineer")} />
        </section>
        <section aria-labelledby="mkt">
          <h2 id="mkt" className="mb-4 text-xl font-semibold">
            In Fluxwren
          </h2>
          <Steps items={half("marketer")} />
          {!half("marketer").every((i) => i.done) && (
            <Button asChild variant="outline" className="mt-4">
              <Link to="destinations">Add a destination</Link>
            </Button>
          )}
        </section>
      </div>
    </>
  );
}

function Steps({ items }: { items: ChecklistItem[] }) {
  return (
    <ol className="relative grid gap-0">
      {items.map((i, n) => (
        <li key={i.id} className="relative flex gap-4 pb-7 last:pb-0">
          {n < items.length - 1 && <span aria-hidden className={`absolute top-7 bottom-1 left-[11px] w-0.5 ${i.done ? "bg-flow" : "bg-border"}`} />}
          {i.done ? (
            <Check className="relative size-6 shrink-0 rounded-full bg-flow p-1 text-white" aria-label="Done" />
          ) : (
            <Circle className="relative size-6 shrink-0 text-input" strokeWidth={2.5} aria-label="Not yet" />
          )}
          <div className="min-w-0">
            <p className={i.done ? "font-medium" : "font-medium text-foreground"}>{i.title}</p>
            {i.missing && <p className="mt-1 text-sm text-muted-foreground">{i.missing}</p>}
            {i.done && i.lastSeenAt && <p className="mt-1 text-sm text-muted-foreground">Last seen {ago(i.lastSeenAt)}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

// B171: a link to the install page with the keys and the platform's snippet filled in.
function SendToEngineer() {
  const { path } = useWorkspace();
  const [platform, setPlatform] = useState("auto");
  const [link, setLink] = useState<{ url: string; platform: string | null; expiresAt: string }>();
  const [busy, setBusy] = useState(false);

  async function create() {
    setBusy(true);
    try {
      setLink(await call("POST", `${path}/install-links`, platform === "auto" ? {} : { platform }));
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog onOpenChange={(o) => !o && setLink(undefined)}>
      <DialogTrigger asChild>
        <Button variant="outline">Send to engineer</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send the install steps</DialogTitle>
          <DialogDescription>Anyone with the link can see the install steps and write keys for 7 days. It holds no secrets.</DialogDescription>
        </DialogHeader>
        {link ? (
          <div className="grid gap-2">
            <Label htmlFor="install-url">Install page</Label>
            <div className="flex gap-2">
              <Input id="install-url" readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
              <Button onClick={() => navigator.clipboard.writeText(link.url)}>Copy</Button>
            </div>
            <p className="text-sm text-muted-foreground">
              {link.platform ? `Filled in for ${PLATFORMS[link.platform as keyof typeof PLATFORMS] ?? link.platform}.` : "The platform was not detected, so the page shows every platform."} Works until {when(link.expiresAt)}.
            </p>
          </div>
        ) : (
          <>
            <div className="grid gap-2">
              <Label htmlFor="platform">Site platform</Label>
              <Select value={platform} onValueChange={setPlatform}>
                <SelectTrigger id="platform">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(PLATFORMS).map(([k, v]) => (
                    <SelectItem key={k} value={k}>
                      {v}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button onClick={create} disabled={busy}>
                Create link
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Today() {
  const { path } = useWorkspace();
  const h = useQuery({ queryKey: ["health", path], queryFn: () => get<Health>(`${path}/health`), refetchInterval: 30_000 });
  const rows = Object.entries(h.data?.windows["24h"] ?? {});
  return (
    <section aria-labelledby="today">
      <h2 id="today" className="mb-3 text-xl font-semibold">
        Last 24 hours
      </h2>
      {rows.length === 0 ? (
        <p className="text-muted-foreground">No deliveries in the last 24 hours.</p>
      ) : (
        <ul className="divide-y border-y">
          {rows.map(([name, d]) => {
            const total = Object.values(d.paths).reduce((n, p) => n + p.total, 0);
            return (
              <li key={name}>
                <Link to={`health#${name}`} className="flex items-baseline justify-between gap-4 py-3 hover:text-ring">
                  <span>
                    <span className="font-medium">{d.title}</span> <span className="font-mono text-sm text-muted-foreground">{name}</span>
                  </span>
                  <span className="text-muted-foreground">{count(total)} routed</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
