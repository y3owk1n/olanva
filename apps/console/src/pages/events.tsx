import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Activity, ArrowLeft, FileText, MousePointer2, Radio, Search, UserRound, X } from "lucide-react";
import { About, called, who } from "@/components/event-about";
import { KNOWN } from "@/components/story";
import { Badge } from "@/components/ui/badge";
import { cameBy } from "@olanva/insights/channels";
import { Mark } from "@/components/logo";
import { Json, Reveal } from "@/components/reveal";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PageHeader } from "@/app/shell";
import { cn } from "@/lib/utils";
import { CopyButton } from "@/components/copy-button";
import {
  ApiFailure,
  get,
  type Delivery,
  type EventDetail,
  type EventRow,
  type Module,
  type NotSent,
  type Source,
} from "@/lib/api";
import { ago, eventLabel, sentence, statusWord, when, heldBecause, sourceName } from "@/lib/format";
import { Failed, useDraft, useWorkspace } from "@/lib/workspace";
import { useEventNames } from "@/components/event-picker";
import { ShowMore } from "@/components/show-more";
import { KindIcon } from "@/components/tool-icon";
import { useCatalogue } from "@/lib/tools";

type Tailed = {
  src: string;
  rcv: string;
  id: string;
  type: string;
  event?: string;
  anonymousId?: string;
  userId?: string;
};

const label = eventLabel;
const ALL = "__all";

export function Events() {
  const { path } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const filter = Object.fromEntries(params);
  const [live, setLive] = useState(false);
  // B225: filters go to the server, so older pages match them too.
  const recent = useInfiniteQuery({
    queryKey: ["events", path, filter],
    queryFn: ({ pageParam }) =>
      get<{ events: EventRow[]; next: string | null }>(
        `${path}/events?${new URLSearchParams({ ...filter, ...(pageParam && { before: pageParam }) })}`,
      ),
    initialPageParam: "",
    getNextPageParam: (last) => last.next,
    refetchInterval: 10_000,
  });
  const sources = useQuery({
    queryKey: ["sources", path],
    queryFn: () => get<{ sources: Source[] }>(`${path}/sources`).then((r) => r.sources),
  });
  const known = useEventNames();
  const names = new Map((sources.data ?? []).map((s) => [s.id, s.name]));
  const source = filter["source"] ?? ALL;
  const event = filter["name"] ? `name:${filter["name"]}` : filter["type"] ? `type:${filter["type"]}` : ALL;
  const narrow = (k: string, v: string | undefined) => {
    const next = { ...filter };
    delete next[k];
    if (k === "name") delete next["type"];
    if (v) next[k] = v;
    setParams(next);
  };

  function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const q = String(new FormData(e.currentTarget).get("q") ?? "").trim();
    narrow("q", q || undefined);
  }

  const all = recent.data?.pages.flatMap((p) => p.events) ?? [];
  // Rows a refresh brought in slide in. The first load and a new search stay still.
  const query = `${path}?${params}`;
  const seen = useRef<{ query: string; keys: Set<string> }>(undefined);
  const keys = all.map((e) => `${e.eventId}-${e.source}`);
  const fresh = new Set(
    recent.data && seen.current?.query === query ? keys.filter((k) => !seen.current!.keys.has(k)) : [],
  );
  useEffect(() => {
    if (recent.data)
      seen.current = {
        query,
        keys: new Set(recent.data.pages.flatMap((p) => p.events).map((e) => `${e.eventId}-${e.source}`)),
      };
  }, [recent.data, query]);
  const rows = all;

  return (
    <>
      <PageHeader title="Live events" lede="What your site and servers sent, and where it went.">
        <Button variant={live ? "secondary" : "outline"} onClick={() => setLive((o) => !o)}>
          <Radio /> {live ? "Stop watching" : "Watch live"}
        </Button>
      </PageHeader>
      {live && <LiveTail names={names} />}
      <div className="mb-4 flex flex-wrap gap-2">
        <form onSubmit={search} className="min-w-60 flex-1" role="search">
          <InputGroup className="bg-card">
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              name="q"
              defaultValue={filter["q"] ?? ""}
              placeholder="Find a person, order or event id"
              aria-label="Search events"
            />
          </InputGroup>
        </form>
        {filter["profile"] && (
          <Button
            variant="secondary"
            className="h-9"
            onClick={() => narrow("profile", undefined)}
            aria-label="Show everyone's events"
          >
            One person
            <X />
          </Button>
        )}
        <Select
          value={event}
          onValueChange={(v) => {
            const next = { ...filter };
            delete next["name"];
            delete next["type"];
            if (v.startsWith("name:")) next["name"] = v.slice(5);
            if (v.startsWith("type:")) next["type"] = v.slice(5);
            setParams(next);
          }}
        >
          <SelectTrigger aria-label="Event" className="w-44 bg-card">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All events</SelectItem>
            <SelectItem value="type:page">Page views</SelectItem>
            <SelectItem value="type:identify">Gave their details</SelectItem>
            {/* Standard events never seen are left out. They would find nothing. */}
            {(known.data ?? [])
              .filter((n) => n.count > 0 || n.planned || n.codeless)
              .map((n) => (
                <SelectItem key={n.name} value={`name:${n.name}`}>
                  {n.name}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
        <Select value={source} onValueChange={(v) => narrow("source", v === ALL ? undefined : v)}>
          <SelectTrigger aria-label="Source" className="w-40 bg-card">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All sources</SelectItem>
            {(sources.data ?? []).map((s) => (
              <SelectItem key={s.id} value={s.name}>
                {s.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {filter["q"] && (
        <p className="mb-3 text-sm text-muted-foreground">
          Matching <span className="font-medium text-foreground">{filter["q"]}</span>.{" "}
          <button type="button" className="underline underline-offset-4" onClick={() => narrow("q", undefined)}>
            Clear
          </button>
        </p>
      )}
      {recent.error ? (
        <Failed error={recent.error} retry={() => recent.refetch()} />
      ) : rows.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Activity />
            </EmptyMedia>
            <EmptyTitle>{Object.keys(filter).length ? "No matching events" : "No events yet"}</EmptyTitle>
            <EmptyDescription>
              {Object.keys(filter).length
                ? "Try other filters."
                : "Events show up a second or two after your site or server sends them."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="rounded-xl border bg-card">
          <Table aria-label="Recent events">
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Event</TableHead>
                <TableHead>Who</TableHead>
                <TableHead className="max-sm:hidden">Source</TableHead>
                <TableHead className="pr-4 text-right max-sm:hidden">When</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((e, i) => {
                const person = called(e);
                const same = i > 0 && called(rows[i - 1]!) === person;
                const Icon =
                  KNOWN[e.name ?? ""]?.icon ??
                  (e.type === "page" ? FileText : e.type === "identify" ? UserRound : MousePointer2);
                return (
                  <TableRow
                    key={`${e.eventId}-${e.source}`}
                    className={cn(
                      "relative",
                      rows[i + 1] && called(rows[i + 1]!) === person && "border-b-0",
                      fresh.has(`${e.eventId}-${e.source}`) && "animate-arrive",
                    )}
                  >
                    <TableCell className="max-w-80 pl-4 font-medium">
                      <span className="flex items-center gap-2.5">
                        <Icon
                          className={cn(
                            "size-4 shrink-0",
                            e.name === "Order Completed" || e.name === "Deal Won"
                              ? "text-flow"
                              : "text-muted-foreground",
                          )}
                          aria-hidden
                        />
                        <Link
                          to={e.eventId}
                          className="shrink-0 after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-ring"
                        >
                          {label(e)}
                        </Link>
                        <About e={e} />
                      </span>
                    </TableCell>
                    <TableCell className="max-w-48 max-sm:pr-4">
                      <span
                        className={cn(
                          "block truncate",
                          same ? "text-muted-foreground/50" : e.person || e.userId ? "" : "text-muted-foreground",
                        )}
                      >
                        {person}
                      </span>
                      {/* On a phone the time sits under the person, as the When column is hidden. */}
                      <span className="block text-xs text-muted-foreground tabular-nums sm:hidden">
                        {ago(e.receivedAt)}
                      </span>
                    </TableCell>
                    <TableCell className="text-muted-foreground max-sm:hidden">{sourceName(e.source)}</TableCell>
                    <TableCell
                      className="pr-4 text-right text-muted-foreground tabular-nums max-sm:hidden"
                      title={when(e.receivedAt)}
                    >
                      {ago(e.receivedAt)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <ShowMore q={recent} what="events" />
        </div>
      )}
    </>
  );
}

// B12 in the console: events as they arrive, before routing.
function LiveTail({ names }: { names: Map<string, string> }) {
  const { path } = useWorkspace();
  const [lines, setLines] = useState<Tailed[]>([]);
  const [state, setState] = useState<"connecting" | "live" | "lost">("connecting");

  useEffect(() => {
    setState("connecting");
    const es = new EventSource(`/api/v1${path}/tail`);
    es.addEventListener("ready", () => setState("live"));
    es.addEventListener("event", (m) => setLines((l) => [JSON.parse(m.data) as Tailed, ...l].slice(0, 200)));
    es.onerror = () => setState("lost");
    return () => es.close();
  }, [path]);

  return (
    <section aria-label="Live" className="mb-6 overflow-hidden rounded-xl border border-primary/25 bg-card">
      <p className="flex items-center gap-2 border-b px-4 py-2 text-sm" aria-live="polite">
        <span
          className={`size-2 rounded-full ${state === "live" ? "animate-pulse bg-flow" : state === "lost" ? "bg-fault" : "bg-caution"}`}
        />
        {state === "live" ? "Listening" : state === "lost" ? "Connection lost. Retrying" : "Connecting"}
      </p>
      <ol className="max-h-72 overflow-y-auto text-sm" aria-label="Live events">
        {lines.length === 0 && (
          <li className="px-4 py-3 text-muted-foreground">
            Waiting for the next event. Open your site in another tab to send one.
          </li>
        )}
        {lines.map((l) => (
          <li
            key={`${l.id}-${l.rcv}`}
            className="grid animate-arrive grid-cols-[5.5rem_minmax(0,1fr)_minmax(0,1fr)] gap-4 border-b px-4 py-1.5 last:border-0"
          >
            <span className="text-muted-foreground tabular-nums">{new Date(l.rcv).toLocaleTimeString()}</span>
            <span className="truncate font-medium">{label(l)}</span>
            <span className="truncate text-muted-foreground">
              {who(l)}, {names.get(l.src) ?? "source"}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

// B34: each copy received, and each destination's status, payload and vendor answer.
export function EventView() {
  const { path } = useWorkspace();
  const { eventId } = useParams();
  const draft = useDraft();
  const catalogue = useCatalogue();
  const q = useQuery({
    queryKey: ["event", path, eventId],
    queryFn: () => get<EventDetail>(`${path}/events/${eventId}`),
    refetchInterval: 5_000,
  });

  if (q.error instanceof ApiFailure && q.error.status === 404)
    return (
      <>
        <PageHeader title="Event not found" lede={q.error.message} />
        <Link to=".." relative="path" className="underline underline-offset-4">
          Back to events
        </Link>
      </>
    );
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  const e = q.data;
  if (!e) return null;
  const first = e.copies[0]!;
  const body = first.body;
  const props = Object.entries((body["properties"] ?? body["traits"] ?? {}) as Record<string, unknown>);
  // How the visit came, for an event off a page.
  const context = body["context"] as Parameters<typeof cameBy>[0];
  const came = context?.page ? cameBy(context) : undefined;
  const module = (dest: string) =>
    catalogue.data?.find((m) => m.name === draft.data?.config.destinations[dest]?.module);

  return (
    <>
      <Link
        to=".."
        relative="path"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Events
      </Link>
      <PageHeader
        title={label({ type: String(body["type"]), event: body["event"] as string })}
        meta={
          <>
            <span title={when(first.receivedAt)}>{ago(first.receivedAt)}</span>
            {first.profileId ? (
              <Link
                to={`../../profiles/${first.profileId}`}
                relative="path"
                className="underline-offset-4 hover:text-foreground hover:underline"
              >
                {who({ userId: body["userId"] as string, anonymousId: body["anonymousId"] as string })}
              </Link>
            ) : (
              <span>{who({ userId: body["userId"] as string, anonymousId: body["anonymousId"] as string })}</span>
            )}
            <CopyButton value={e.eventId} label="Copy the event id" text="Copy id" />
          </>
        }
      />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section aria-labelledby="deliveries" className="min-w-0">
          <h2 id="deliveries" className="mb-3 text-xl font-semibold">
            Where it went
          </h2>
          {e.deliveries.length + e.notSent.length === 0 ? (
            <Empty className="border">
              <EmptyHeader>
                <EmptyTitle>No destination took this event</EmptyTitle>
                <EmptyDescription>It may be held back by consent or the tracking plan.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="divide-y rounded-xl border bg-card">
              {e.deliveries.map((d) => (
                <DeliveryRow key={`${d.destination}-${d.path}`} d={d} module={module(d.destination)} />
              ))}
              {e.notSent.map((n) => (
                <NotSentRow key={n.destination} n={n} module={catalogue.data?.find((m) => m.name === n.module)} />
              ))}
            </ul>
          )}
        </section>
        <aside className="min-w-0 self-start divide-y rounded-xl border bg-card">
          {came && (
            <section aria-labelledby="came" className="px-5 py-4">
              <h2 id="came" className="mb-2 font-semibold">
                What brought them
              </h2>
              <p className="flex items-center gap-2">
                {came.site && <Mark name={came.site} />}
                {came.channel === "Direct" ? "Typed the address, or a link that doesn't say" : came.channel}
              </p>
              {came.campaign && <p className="mt-0.5 text-sm text-muted-foreground">Campaign {came.campaign}</p>}
              {first.profileId && (
                <Link
                  to={`../../profiles/${first.profileId}`}
                  relative="path"
                  className="mt-2 inline-block text-sm font-medium underline underline-offset-4"
                >
                  See all they did
                </Link>
              )}
            </section>
          )}
          <section aria-labelledby="props" className="px-5 py-4">
            <h2 id="props" className="mb-2 font-semibold">
              {body["type"] === "identify" ? "Traits" : "Properties"}
            </h2>
            {props.length === 0 ? (
              <p className="text-sm text-muted-foreground">None</p>
            ) : (
              <dl className="grid gap-2 text-sm">
                {props.map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="break-all">
                      {typeof v === "object" && v !== null
                        ? JSON.stringify(v)
                        : (amount(k, v, body["properties"]) ?? String(v))}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
          <section aria-labelledby="copies" className="px-5 py-4">
            <h2 id="copies" className="mb-2 font-semibold">
              Received
            </h2>
            <ul className="grid grid-cols-[minmax(0,1fr)] gap-2 text-sm">
              {e.copies.map((c, i) => (
                <li key={i}>
                  <Reveal label={`From ${sourceName(c.source)}, ${ago(c.receivedAt)}`}>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {c.configVersion === null
                        ? "From before anything was published"
                        : `Routed by published version ${c.configVersion}`}
                    </p>
                    <Json value={c.body} />
                  </Reveal>
                </li>
              ))}
            </ul>
          </section>
        </aside>
      </div>
    </>
  );
}

// An amount in the event's currency, as a marketer reads it: value 70 with currency USD is $70.00.
const AMOUNTS = new Set(["value", "revenue", "total", "subtotal", "price", "tax", "shipping", "discount"]);
function amount(key: string, v: unknown, props: unknown): string | undefined {
  const currency = (props as Record<string, unknown> | undefined)?.["currency"];
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  if (!AMOUNTS.has(key) || typeof currency !== "string" || typeof n !== "number" || !Number.isFinite(n))
    return undefined;
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).format(n);
  } catch {
    return undefined; // not a currency code Intl knows
  }
}

const TONE: Record<string, string> = {
  sent: "bg-flow/10 text-flow",
  fired: "bg-flow/10 text-flow",
  dead: "bg-fault/10 text-fault",
  failed: "bg-fault/10 text-fault",
  retrying: "bg-caution/10 text-caution",
  pending: "bg-caution/10 text-caution",
  unconfirmed: "bg-caution/10 text-caution",
};

// B234: a destination with no delivery of its own, quieter than one with one.
function NotSentRow({ n, module }: { n: NotSent; module: Module | undefined }) {
  return (
    <li className="px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <KindIcon module={module} className="size-8 opacity-60" />
        <span className="min-w-0">
          <span className="block font-medium text-muted-foreground">{module?.title ?? n.module}</span>
          <span className="block text-xs text-muted-foreground">{n.destination}</span>
        </span>
        <Badge variant="outline" className="ml-auto text-muted-foreground">
          {n.why === "warehouse" ? "In batches" : "Not sent"}
        </Badge>
      </div>
      <p className="mt-1.5 pl-11 text-sm text-muted-foreground">{n.reason}</p>
    </li>
  );
}

function DeliveryRow({ d, module }: { d: Delivery; module: Module | undefined }) {
  return (
    <li className="px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <KindIcon module={module} className="size-8" />
        <span className="min-w-0">
          <span className="block font-medium">{module?.title ?? d.destination}</span>
          <span className="block text-xs text-muted-foreground">
            <span>{d.destination}</span>, {d.path === "browser" ? "from the browser" : "from the server"}
          </span>
        </span>
        <Badge variant="secondary" className={`ml-auto ${TONE[d.status] ?? ""}`}>
          {sentence(statusWord(d.label))}
        </Badge>
      </div>
      <div className="mt-1.5 pl-11 text-sm text-muted-foreground">
        {d.skipReason && <p>Held back because {heldBecause(d.skipReason)}</p>}
        {d.fallback && <p>Sent from the server because the browser copy did not arrive</p>}
        <p>
          {d.attempts > 0 && `${d.attempts} ${d.attempts === 1 ? "attempt" : "attempts"}. `}
          {d.status === "retrying" && d.nextAt ? `Next try ${ago(d.nextAt)}` : `Updated ${ago(d.updatedAt)}`}
        </p>
      </div>
      {d.error && (
        <div className="mt-2 ml-11 rounded-lg bg-fault-soft px-3 py-2 text-sm">
          <p className="font-medium text-fault">{d.error.message}</p>
          {d.error.field && <p className="mt-1">Field: {d.error.field}</p>}
          {d.error.fix && <p className="mt-1">{d.error.fix}</p>}
        </div>
      )}
      {(d.payload != null || d.response != null) && (
        <Reveal label="What was sent and the answer" className="mt-2 ml-11">
          <div className="grid grid-cols-[minmax(0,1fr)] gap-2 md:grid-cols-2">
            <Json value={d.payload} title="Sent" />
            <Json value={d.response} title="Answer" />
          </div>
        </Reveal>
      )}
    </li>
  );
}
