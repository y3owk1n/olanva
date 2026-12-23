import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, RefreshCw, TriangleAlert, X } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { Confirm } from "@/components/confirm";
import { CopyButton } from "@/components/copy-button";
import { SendToEngineer } from "@/components/send-to-engineer";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { type Source, type SourceHealth, call, get } from "@/lib/api";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";
import { can, showError, useWorkspace } from "@/lib/workspace";
import { Panel } from "@/pages/sources/panel";
import { type Step, Steps } from "@/pages/sources/steps";

// B276: the addresses a website's events are taken from, and any that has the tag and isn't on the list.
export function Addresses({ source }: { source: Source }) {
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

export function WebsiteSetup({ source }: { source: Source }) {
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
