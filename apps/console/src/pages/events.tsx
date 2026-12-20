import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/app/shell";
import { ApiFailure, get, type Delivery, type EventDetail, type EventRow, type Source } from "@/lib/api";
import { ago, when } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";

type Tailed = { src: string; rcv: string; id: string; type: string; event?: string; anonymousId?: string; userId?: string };

const label = (e: { type: string; name?: string | null; event?: string }) => (e.type === "track" ? (e.event ?? e.name ?? "track") : e.type);

export function Events() {
  const { path } = useWorkspace();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const filter = Object.fromEntries(params);
  const recent = useQuery({ queryKey: ["events", path, filter], queryFn: () => get<{ events: EventRow[] }>(`${path}/events?${params}`), refetchInterval: 10_000 });
  const sources = useQuery({ queryKey: ["sources", path], queryFn: () => get<{ sources: Source[] }>(`${path}/sources`) });
  const names = new Map((sources.data?.sources ?? []).map((s) => [s.id, s.name]));

  function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const q = String(new FormData(e.currentTarget).get("q") ?? "").trim();
    if (!q) return setParams({});
    // An event id goes straight to the event. Anything else is a person or an event name.
    if (/^[0-9a-f-]{36}$/i.test(q)) return navigate(q);
    setParams(q.includes(" ") || /^[A-Z]/.test(q) ? { name: q } : { id: q });
  }

  const rows = recent.data?.events ?? [];
  return (
    <>
      <PageHeader title="Events" lede="What your site and servers sent, and where each event went." />
      <form onSubmit={search} className="mb-8 flex max-w-2xl gap-2" role="search">
        <Input name="q" defaultValue={filter["name"] ?? filter["id"] ?? ""} placeholder="Event id, user id, visitor id or event name" aria-label="Search events" />
        <Button type="submit" variant="outline">
          Search
        </Button>
      </form>
      <LiveTail names={names} />
      <h2 className="mt-12 mb-3 text-xl font-semibold">{filter["name"] || filter["id"] ? "Matching events" : "Recent events"}</h2>
      {rows.length === 0 ? (
        <p className="text-muted-foreground">No routed events match. Events appear a second or two after they arrive.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Event</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Who</TableHead>
              <TableHead className="text-right">Received</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((e) => (
              <TableRow key={`${e.eventId}-${e.source}`}>
                <TableCell>
                  <Link to={e.eventId} className="font-mono text-[13px] underline-offset-4 hover:underline">
                    {label(e)}
                  </Link>
                </TableCell>
                <TableCell>{e.source}</TableCell>
                <TableCell className="max-w-56 truncate font-mono text-[13px]">{e.userId ?? e.anonymousId}</TableCell>
                <TableCell className="text-right text-muted-foreground" title={when(e.receivedAt)}>
                  {ago(e.receivedAt)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

// B12 in the console: events as they arrive, before routing.
function LiveTail({ names }: { names: Map<string, string> }) {
  const { path } = useWorkspace();
  const [on, setOn] = useState(false);
  const [lines, setLines] = useState<Tailed[]>([]);
  const [state, setState] = useState<"connecting" | "live" | "lost">("connecting");

  useEffect(() => {
    if (!on) return;
    setState("connecting");
    const es = new EventSource(`/api/v1${path}/tail`);
    es.addEventListener("ready", () => setState("live"));
    es.addEventListener("event", (m) => setLines((l) => [JSON.parse(m.data) as Tailed, ...l].slice(0, 200)));
    es.onerror = () => setState("lost");
    return () => es.close();
  }, [on, path]);

  return (
    <section aria-labelledby="tail">
      <div className="mb-3 flex items-center gap-3">
        <h2 id="tail" className="text-xl font-semibold">
          Live
        </h2>
        {on && (
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {state === "live" ? "Listening" : state === "lost" ? "Connection lost. Retrying" : "Connecting"}
          </span>
        )}
        <Button variant="outline" size="sm" className="ml-auto" onClick={() => setOn((o) => !o)}>
          {on ? "Stop" : "Watch live"}
        </Button>
      </div>
      {on && (
        <ol className="max-h-80 overflow-y-auto rounded-md border bg-card font-mono text-[13px]" aria-label="Live events">
          {lines.length === 0 && <li className="px-4 py-3 font-sans text-muted-foreground">Waiting for the next event. Open your site in another tab to send one.</li>}
          {lines.map((l) => (
            <li key={`${l.id}-${l.rcv}`} className="flex gap-4 border-b px-4 py-1.5 last:border-0">
              <span className="text-muted-foreground tabular-nums">{new Date(l.rcv).toLocaleTimeString()}</span>
              <span className="w-24 truncate text-muted-foreground">{names.get(l.src) ?? "source"}</span>
              <span className="font-medium">{label(l)}</span>
              <span className="ml-auto truncate text-muted-foreground">{l.userId ?? l.anonymousId}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

const STATUS_TONE: Record<string, string> = { sent: "text-flow", fired: "text-flow", dead: "text-fault", failed: "text-fault", retrying: "text-caution", pending: "text-caution", unconfirmed: "text-caution" };
const SHOWN: Record<string, string> = { fired: "tag fired" };

// B34: each copy received, and each destination's status, payload and vendor answer.
export function EventView() {
  const { path } = useWorkspace();
  const { eventId } = useParams();
  const q = useQuery({ queryKey: ["event", path, eventId], queryFn: () => get<EventDetail>(`${path}/events/${eventId}`), refetchInterval: 5_000 });

  if (q.error instanceof ApiFailure && q.error.status === 404)
    return (
      <>
        <PageHeader title="Event not found" lede={q.error.message} />
        <Link to=".." relative="path" className="underline underline-offset-4">
          Back to events
        </Link>
      </>
    );
  const e = q.data;
  if (!e) return null;
  const first = e.copies[0]!.body;
  return (
    <>
      <PageHeader title={label({ type: String(first["type"]), event: first["event"] as string })} lede={`Event ${e.eventId}`} />
      <section aria-labelledby="copies" className="mb-10">
        <h2 id="copies" className="mb-3 text-xl font-semibold">
          Received
        </h2>
        <ul className="grid gap-3">
          {e.copies.map((c, i) => (
            <li key={i}>
              <details className="rounded-md border bg-card">
                <summary className="cursor-pointer px-4 py-2.5">
                  From <span className="font-medium">{c.source}</span> {ago(c.receivedAt)}, routed under version {c.configVersion}
                </summary>
                <Json value={c.body} />
              </details>
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="deliveries">
        <h2 id="deliveries" className="mb-3 text-xl font-semibold">
          Deliveries
        </h2>
        {e.deliveries.length === 0 ? <p className="text-muted-foreground">No destination took this event.</p> : <ul className="grid gap-3">{e.deliveries.map((d) => <DeliveryRow key={`${d.destination}-${d.path}`} d={d} />)}</ul>}
      </section>
    </>
  );
}

function DeliveryRow({ d }: { d: Delivery }) {
  return (
    <li className="rounded-md border bg-card">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-3">
        <span className="font-medium">{d.destination}</span>
        <span className="text-sm text-muted-foreground">{d.path}</span>
        <span className={`font-medium ${STATUS_TONE[d.status] ?? ""}`}>{SHOWN[d.status] ?? d.status}</span>
        {d.skipReason && <span className="text-sm text-muted-foreground">because {d.skipReason}</span>}
        {d.fallback && <span className="text-sm text-muted-foreground">sent on the server because the browser copy did not arrive</span>}
        <span className="ml-auto text-sm text-muted-foreground">
          {d.attempts > 0 && `${d.attempts} ${d.attempts === 1 ? "attempt" : "attempts"}. `}
          {d.status === "retrying" && d.nextAt ? `Next try ${ago(d.nextAt)}` : `Updated ${ago(d.updatedAt)}`}
        </span>
      </div>
      {d.error && (
        <div className="border-t bg-fault/5 px-4 py-3 text-sm">
          <p className="font-medium text-fault">{d.error.message}</p>
          {d.error.field && <p className="mt-1">Field: <span className="font-mono">{d.error.field}</span></p>}
          {d.error.fix && <p className="mt-1">{d.error.fix}</p>}
        </div>
      )}
      {(d.payload != null || d.response != null) && (
        <details className="border-t">
          <summary className="cursor-pointer px-4 py-2 text-sm">Payload and answer</summary>
          <div className="grid gap-px md:grid-cols-2">
            <Json value={d.payload} title="Sent" />
            <Json value={d.response} title="Answer" />
          </div>
        </details>
      )}
    </li>
  );
}

function Json({ value, title }: { value: unknown; title?: string }) {
  return (
    <div className="min-w-0 border-t px-4 py-3">
      {title && <p className="mb-1 text-sm font-medium">{title}</p>}
      <pre className="overflow-x-auto font-mono text-xs leading-relaxed">{value == null ? "nothing" : JSON.stringify(value, null, 2)}</pre>
    </div>
  );
}
