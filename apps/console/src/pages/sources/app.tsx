import { type ConsentItem, DEFAULT_CONSENT } from "@olanva/consent";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import { CopyButton } from "@/components/copy-button";
import { Reveal } from "@/components/reveal";
import { SettingFields, readSettings, words } from "@/components/setting-fields";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FieldGroup } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { type Connector, type JsonSchema, type Source, type SourceHealth, call, get } from "@/lib/api";
import { TOOLS } from "@/lib/consent-tools";
import { DayCounts } from "@/lib/day-counts";
import { ago, count, plural } from "@/lib/format";
import { money } from "@/lib/insights";
import { useSources } from "@/lib/sources";
import { Failed, can, showError, useDraft, useWorkspace } from "@/lib/workspace";
import { Panel } from "@/pages/sources/panel";
import { lost } from "@/lib/missing";

// B189: a connected app's address or schedule, what arrived, what was turned away, and its settings.
export function AppBody({ source, module }: { source: Source; module: Connector | undefined }) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const health = useQuery({
    queryKey: ["source-health", path, source.id],
    queryFn: () => get<SourceHealth>(`${path}/sources/${source.id}/health`),
    refetchInterval: 30_000,
  });
  const [editing, setEditing] = useState(false);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!module) return;
    try {
      await call("PATCH", `${path}/sources/${source.id}`, {
        settings: readSettings(module.settings, new FormData(e.currentTarget)),
      });
      await qc.invalidateQueries({ queryKey: ["sources", path] });
      setEditing(false);
    } catch (err) {
      showError(err);
    }
  }

  const h = health.data;
  const costs = module?.kind === "costs";
  const pull = module?.kind === "pull" || costs;
  const page = module?.kind === "page";
  return (
    <>
      {lost(health) && <Failed error={health.error} retry={() => health.refetch()} />}
      {h && (
        <>
          {page ? (
            <OnPage source={source} module={module!} days={h.days} />
          ) : pull ? (
            <Panel id="pull" title={`Reading from ${module!.title}`}>
              <p className="text-sm">
                {h.lastOkAt
                  ? `Last good read ${ago(h.lastOkAt)}.`
                  : costs
                    ? "Not read yet. The first read starts within a minute and takes the last 90 days."
                    : "Not read yet. The first read starts within five minutes and takes only what changed since you connected."}
              </p>
              {h.lastError && (
                <Alert variant="destructive" className="mt-3">
                  <TriangleAlert />
                  <AlertTitle>The last read failed {ago(h.lastError.at)}</AlertTitle>
                  <AlertDescription>
                    {h.lastError.message}.{" "}
                    {costs
                      ? "It tries again within the hour."
                      : "The next read continues from where the last good one stopped."}
                  </AlertDescription>
                </Alert>
              )}
            </Panel>
          ) : (
            <Panel
              id="hook"
              title="Webhook address"
              lede={
                module?.secrets.length
                  ? "Paste it into the app's webhook settings, with the same signing secret."
                  : "Paste it into the app's webhook settings. Share it with that app only."
              }
            >
              {h.hookUrl ? (
                <InputGroup>
                  <InputGroupInput
                    readOnly
                    value={h.hookUrl}
                    aria-label="Webhook address"
                    className="font-mono text-xs"
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <InputGroupAddon align="inline-end">
                    <CopyButton value={h.hookUrl!} label={"Copy the webhook address"} />
                  </InputGroupAddon>
                </InputGroup>
              ) : (
                <div className="text-sm text-muted-foreground">
                  <p>
                    Olanva doesn&apos;t know its public address yet, so it can&apos;t show this one. Ask whoever runs
                    Olanva to set it.
                  </p>
                  <Reveal label="For whoever runs Olanva" className="mt-2">
                    <p className="mt-1">
                      Set OLANVA_COLLECTOR_URL to the collector&apos;s public address. This source&apos;s address is
                      that followed by /v1/hooks/{source.id}.
                    </p>
                  </Reveal>
                </div>
              )}
            </Panel>
          )}
          {costs && source.cost && (
            <Panel id="cost" title="What it cost">
              <p className="text-sm">
                {source.cost.spend ? (
                  <>
                    <span className="font-semibold">{money(source.cost.spend, source.cost.currency)}</span> in the last
                    30 days.{" "}
                    <Link to="../../performance" relative="path" className="font-medium underline underline-offset-4">
                      See what it brought
                    </Link>
                  </>
                ) : (
                  "Nothing in the last 30 days."
                )}
              </p>
            </Panel>
          )}
          {!costs && !page && (
            <Panel id="received" title="What arrived">
              <div className="grid gap-5 sm:grid-cols-2">
                {!pull && (
                  <p className="text-sm sm:col-span-2">
                    {h.lastOkAt ? `Last good webhook ${ago(h.lastOkAt)}.` : "Nothing has arrived yet."}
                  </p>
                )}
                {pull && h.days.length === 0 && (
                  <p className="text-sm sm:col-span-2">Nothing has changed in {module!.title} since you connected.</p>
                )}
                {h.days.length > 0 && (
                  <>
                    <DayCounts
                      title="Received"
                      label="Received per day"
                      days={h.days.map((d) => ({ day: d.day, count: d.received }))}
                    />
                    <DayCounts
                      title="Turned away"
                      label="Rejected per day"
                      days={h.days.map((d) => ({ day: d.day, count: d.rejected }))}
                    />
                    {h.days.some((d) => d.suppressed > 0) && (
                      <DayCounts
                        title="Dropped as erased people's"
                        label="Dropped as erased people's, per day"
                        days={h.days.map((d) => ({ day: d.day, count: d.suppressed }))}
                      />
                    )}
                  </>
                )}
              </div>
            </Panel>
          )}
          {!costs && !page && (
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
                          {plural(r.count, "time")}, last {ago(r.lastSeenAt)}
                        </span>
                      </p>
                      {r.sample && (
                        <Reveal label="The latest one">
                          <pre className="mt-2 overflow-x-auto rounded-lg bg-muted/60 px-3 py-2 font-mono text-xs">
                            {r.sample}
                          </pre>
                        </Reveal>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          )}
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
                  <dd className="break-all">{shown(source.settings[k] ?? p.default, p.pick)}</dd>
                </div>
              ))}
            </dl>
          )}
        </Panel>
      )}
    </>
  );
}

// B360: a consent banner shows only while Consent hears its answers, which is part of the draft.
function AsksConsent({ sites, module }: { sites: string[]; module: Connector }) {
  const { ws } = useWorkspace();
  const draft = useDraft();
  const on = new Intl.ListFormat("en").format(sites);
  if (!draft.data) return null;
  const consent = (draft.data.config.consent as ConsentItem | undefined) ?? DEFAULT_CONSENT;
  const heard = consent.adapter.adapter === "api";
  const waits = draft.data.changes.some((c) => c.item === "consent");
  if (!heard)
    return (
      <Panel
        id="on-page"
        title="Not showing yet"
        lede={`Consent is set to "${TOOLS[consent.adapter.adapter].label}", so this banner stays away.`}
      >
        {can(ws, "edit") ? (
          <Button
            disabled={draft.save.isPending}
            onClick={() =>
              draft.save.mutate((cfg) => {
                cfg.consent = {
                  ...((cfg.consent as ConsentItem | undefined) ?? DEFAULT_CONSENT),
                  adapter: { adapter: "api" },
                };
                return cfg;
              })
            }
          >
            Use this banner
          </Button>
        ) : (
          <p className="text-sm">Ask someone who can change the setup to pick Olanva&apos;s banner under Consent.</p>
        )}
      </Panel>
    );
  return (
    <Panel
      id="on-page"
      title={waits ? "Publish to show it" : "Asking your visitors"}
      lede={waits ? `It shows on ${on} within a minute of publishing.` : `On ${on}.`}
    >
      {!waits && <p className="text-sm">{module.tryIt}</p>}
      <p className={waits ? "text-sm" : "mt-3 text-sm"}>
        It asks about each choice under{" "}
        <Link to="../../consent" relative="path" className="font-medium underline underline-offset-4">
          Consent
        </Link>
        . Nothing goes to your tools until a visitor answers.
      </p>
      <OwnCode module={module} />
      <Reveal label="Make other scripts wait too" className="mt-3">
        <p className="mt-2 text-sm text-muted-foreground">
          Olanva holds back only what goes through it. For your developer: mark any other script on your site, such as a
          chat or a video, and it runs once the visitor allows what it needs.
        </p>
        <CodeBox
          code={`<script type="text/plain" data-olanva-needs="${consent.purposes.includes("marketing") ? "marketing" : (consent.purposes[0] ?? "analytics")}" src="https://..."></script>`}
          label="Copy the example"
        />
      </Reveal>
    </Panel>
  );
}

function CodeBox({ code, label }: { code: string; label: string }) {
  return (
    <div className="mt-2 flex items-start gap-2 rounded-lg border bg-muted/50 py-2 pr-2 pl-3">
      <pre className="min-w-0 flex-1 overflow-x-auto py-1 font-mono text-xs leading-relaxed">{code}</pre>
      <CopyButton value={code} label={label} />
    </div>
  );
}

function OwnCode({ module }: { module: Connector }) {
  if (!module.ownCode) return null;
  return (
    <Reveal label="Use your own design" className="mt-4">
      <p className="mt-2 text-sm text-muted-foreground">
        For your developer. It goes anywhere on the site after the Olanva tag, and the plugin does the rest.
      </p>
      <CodeBox code={module.ownCode} label="Copy the code" />
    </Reveal>
  );
}

// B340: which sites it runs on, and how many it counted.
function OnPage({ source, module, days }: { source: Source; module: Connector; days: SourceHealth["days"] }) {
  const { title } = module;
  const sites = useSources()
    .data?.filter((s) => s.type === "browser")
    .flatMap((s) => s.origins.map((o) => o.replace(/^https?:\/\//, "")));
  if (sites && !sites.length)
    return (
      <Panel
        id="on-page"
        title="Add your website first"
        lede={
          module.asksConsent
            ? "The banner comes with the Olanva tag, and no website has one yet."
            : `${title} is counted by the Olanva tag, and no website has one yet.`
        }
      >
        <Button asChild>
          <Link to="../../sources?do=add" relative="path">
            Add your website
          </Link>
        </Button>
      </Panel>
    );
  if (module.asksConsent) return sites ? <AsksConsent sites={sites} module={module} /> : null;
  return (
    <Panel
      id="on-page"
      title={source.page?.month ? `${count(source.page.month)} in 30 days` : "None counted yet"}
      {...(sites && { lede: `Watching ${new Intl.ListFormat("en").format(sites)}.` })}
    >
      {source.page?.month ? (
        <DayCounts
          title="Counted"
          label="Counted per day"
          days={days.map((d) => ({ day: d.day, count: d.received }))}
        />
      ) : (
        <p className="text-sm">
          {module.tryIt ?? "Open a page with it on your site and send one yourself."} It is counted here within a
          minute.
        </p>
      )}
      {!!source.page?.month && module.tryIt && (
        <p className="mt-4 text-sm text-muted-foreground">
          To see it yourself: {module.tryIt.charAt(0).toLowerCase() + module.tryIt.slice(1)}
        </p>
      )}
      <OwnCode module={module} />
    </Panel>
  );
}

// A saved setting in words: text as it is, a list or map as lines.
function shown(v: unknown, pick?: JsonSchema["pick"]): React.ReactNode {
  if (pick === "colour" && typeof v === "string")
    return (
      <span className="inline-flex items-center gap-2">
        <span aria-hidden className="size-4 rounded-sm border" style={{ background: v }} /> {v}
      </span>
    );
  if (v === undefined || v === null || v === "") return <span className="text-muted-foreground">Not set</span>;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "object")
    return (
      Object.entries(v as Record<string, unknown>)
        .map(([a, b]) => `${a}: ${String(b)}`)
        .join(", ") || <span className="text-muted-foreground">Not set</span>
    );
  return String(v);
}
