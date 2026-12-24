import { DEFAULT_CONSENT } from "@olanva/consent";
import { ArrowLeft, CirclePause, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { PageHeader } from "@/app/shell";
import { CodeLink } from "@/components/code-link";
import { Confirm } from "@/components/confirm";
import { KindIcon } from "@/components/tool-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { type Destination } from "@/lib/api";
import { ago, purposeLabel, sourceName } from "@/lib/format";
import { useSources } from "@/lib/sources";
import { useCatalogue, useConnections, useStopped } from "@/lib/tools";
import { Skeleton } from "@/components/ui/skeleton";
import { Failed, FailedPart, can, useDraft, useMe, useWorkspace } from "@/lib/workspace";
import { ChosenEvents, Rules } from "@/pages/destinations/events";
import { DestinationForm, checkConnection } from "@/pages/destinations/form";
import { SyncedAudiences, WarehouseLoads } from "@/pages/destinations/syncs";
import { VendorTest } from "@/pages/destinations/test-send";
import { lost } from "@/lib/missing";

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
  const failed = lost(draft, catalogue);
  if (failed) return <Failed error={failed} retry={() => void Promise.all([draft.refetch(), catalogue.refetch()])} />;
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
                    ) : connections.data ? (
                      "Not set"
                    ) : connections.error ? (
                      <FailedPart error={connections.error}>Couldn&apos;t be read just now</FailedPart>
                    ) : (
                      <Skeleton className="h-5 w-32" />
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
