import { Link } from "react-router";
import { EventPicker, useEventNames } from "@/components/event-picker";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Destination, Module, Path, Rule } from "@/lib/api";
import { count, keyLabel } from "@/lib/format";
import { SavedInput } from "@/lib/saved-input";
import { arrival, listed } from "@/lib/tracking";
import { cn } from "@/lib/utils";
import { Overrides } from "@/pages/destinations/overrides";

// The Select value for no `as`, since an item's value cannot be empty.
const USUAL = "__usual";

const PATHS: Record<Path, string> = { server: "From the server", browser: "From the browser", both: "Both, sent once" };

// What the tool gets from the events arriving now, each in its own words, drawn as a line across.
function Arrives({ d, module }: { d: Destination; module: Module }) {
  const known = useEventNames();
  const events = (known.data ?? []).filter((e) => e.count > 0).slice(0, 8);
  if (!module.arrivesAs || !events.length) return null;
  return (
    <div className="mb-10">
      <h2 className="text-xl font-semibold">What {module.title} gets</h2>
      <p className="mt-1 mb-4 text-muted-foreground">
        Your events from the last 30 days, and what {module.title} calls each one.{" "}
        <Link to="../../flow" relative="path" className="text-foreground underline underline-offset-4">
          See how many got there
        </Link>
      </p>
      <ul aria-label={`What ${module.title} gets`} className="grid gap-px overflow-hidden rounded-xl border bg-border">
        {events.map((e) => {
          const { as, own, some, why } = arrival(d, module, e.name);
          return (
            <li
              key={e.name}
              className="grid grid-cols-[minmax(0,1fr)_3.5rem_minmax(0,1fr)] items-center gap-3 bg-card px-4 py-2.5"
            >
              <span className="min-w-0">
                <span className="block truncate font-medium">{e.name}</span>
                <span className="block text-xs text-muted-foreground">{count(e.count)} times</span>
              </span>
              <span aria-hidden className="flex items-center">
                <span className={cn("h-0.5 flex-1", as ? "bg-flow" : "bg-border")} />
                <span className={cn("size-2 rounded-full", as ? "bg-flow" : "border-2 border-border")} />
              </span>
              <span className="min-w-0">
                {as ? (
                  <>
                    <span className="block truncate font-medium">{as}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {own ? "One of its own events" : "A custom event"}
                      {some && ", when its rule allows"}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="block text-muted-foreground">Not sent</span>
                    {why === "unknown" && (
                      <span className="block text-xs text-muted-foreground">
                        {module.title} has no such event. Add it below and pick one.
                      </span>
                    )}
                  </>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function Rules({
  d,
  module,
  edit,
  update,
}: {
  d: Destination;
  module: Module;
  edit: boolean;
  update: (fn: (x: Destination) => void) => void;
}) {
  const own = listed(d, module);
  const rules = Object.entries(own).filter(([k]) => k !== "*");
  const others = "*" in own;
  const paths = (module.browser ? ["server", "browser", "both"] : ["server"]) as Path[];
  const set = (key: string, rule: Rule | null) =>
    update((x) => {
      // No events map means every event on the default path. Writing one rule keeps that with "*".
      x.events = { ...listed(x, module) };
      if (rule) x.events[key] = rule;
      else delete x.events[key];
    });

  return (
    <section aria-labelledby="rules">
      <Arrives d={d} module={module} />
      <h2 id="rules" className="text-xl font-semibold">
        Change what it gets
      </h2>
      <p className="mt-1 mb-4 text-muted-foreground">
        Send one event another way, give it another name, or leave it out.
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Event</TableHead>
            <TableHead>Sent</TableHead>
            <TableHead>Arrives as</TableHead>
            <TableHead className="w-0">
              <span className="sr-only">More</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rules.map(([k, r]) => (
            <TableRow key={k}>
              <TableCell className="font-mono text-[13px]">{keyLabel(k)}</TableCell>
              <TableCell>
                <Select
                  value={r.off ? "off" : (r.path ?? module.defaultPath)}
                  disabled={!edit}
                  onValueChange={(v) => {
                    const { off: _off, ...rest } = r;
                    set(
                      k,
                      v === "off" ? { ...rest, off: true } : { ...rest, ...(paths.length > 1 && { path: v as Path }) },
                    );
                  }}
                >
                  <SelectTrigger size="sm" aria-label={`Path for ${k}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {paths
                      .filter((p) => p !== "both" || !module.pairs || module.pairs.includes(k))
                      .map((p) => (
                        <SelectItem key={p} value={p}>
                          {PATHS[p]}
                        </SelectItem>
                      ))}
                    <SelectItem value="off">Not sent</SelectItem>
                  </SelectContent>
                </Select>
              </TableCell>
              <TableCell>
                {module.names ? (
                  <Select
                    value={r.as ?? USUAL}
                    disabled={!edit}
                    onValueChange={(v) => {
                      const { as: _old, ...rest } = r;
                      set(k, v === USUAL ? rest : { ...rest, as: v });
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label={`Name ${k} arrives as`}
                      className="w-full font-mono text-[13px]"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={USUAL} className="font-sans">
                        Its usual name
                      </SelectItem>
                      {module.names.map((n) => (
                        <SelectItem key={n} value={n} className="font-mono text-[13px]">
                          {n}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <SavedInput
                    saved={r.as ?? ""}
                    placeholder={k}
                    disabled={!edit}
                    aria-label={`Name ${k} arrives as`}
                    className="h-8 font-mono text-[13px]"
                    onSave={(text) => {
                      const as = text.trim();
                      if (as === (r.as ?? "")) return;
                      const { as: _old, ...rest } = r;
                      set(k, as ? { ...rest, as } : rest);
                    }}
                  />
                )}
              </TableCell>
              <TableCell className="whitespace-nowrap">
                <Overrides event={k} rule={r} edit={edit} save={(next) => set(k, next)} />
                {edit && (
                  <Button variant="ghost" size="sm" onClick={() => set(k, null)} aria-label={`Stop listing ${k}`}>
                    Remove
                  </Button>
                )}
              </TableCell>
            </TableRow>
          ))}
          <TableRow>
            <TableCell className="text-muted-foreground">
              {rules.length ? "Every other event" : "Every event"}
            </TableCell>
            {module.onlyNamed ? (
              <TableCell colSpan={3} className="whitespace-normal text-muted-foreground">
                Not sent. {module.title} counts each event it gets as a conversion, so add only those that are.
              </TableCell>
            ) : (
              <TableCell colSpan={3}>
                <Select
                  value={others ? "send" : "skip"}
                  disabled={!edit}
                  onValueChange={(v) =>
                    update((x) => {
                      x.events ??= {};
                      if (v === "send") x.events["*"] = {};
                      else delete x.events["*"];
                    })
                  }
                >
                  <SelectTrigger size="sm" aria-label="Every other event">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="send">Sent, {PATHS[module.defaultPath].toLowerCase()}</SelectItem>
                    <SelectItem value="skip">Not sent</SelectItem>
                  </SelectContent>
                </Select>
              </TableCell>
            )}
          </TableRow>
        </TableBody>
      </Table>
      {edit && (
        <EventPicker
          label="Event to add"
          placeholder="Add an event"
          value=""
          onChange={(k) => set(k, {})}
          calls
          exclude={rules.map(([k]) => k)}
          className="mt-4 w-full max-w-md"
        />
      )}
    </section>
  );
}

// B213: the events an engagement tool gets, each on the person it already has. None until chosen.
export function ChosenEvents({
  d,
  module,
  edit,
  update,
}: {
  d: Destination;
  module: Module;
  edit: boolean;
  update: (fn: (x: Destination) => void) => void;
}) {
  const chosen = Object.entries(d.events ?? {}).filter(([k]) => k !== "*");
  const set = (key: string, rule: Rule | null) =>
    update((x) => {
      x.events ??= {};
      if (rule) x.events[key] = rule;
      else delete x.events[key];
      if (!Object.keys(x.events).length) delete x.events;
    });

  return (
    <section aria-labelledby="chosen-events">
      <h2 id="chosen-events" className="text-xl font-semibold">
        Events
      </h2>
      <p className="mt-1 mb-4 text-muted-foreground">
        Events {module.title} gets, so a journey there can start from them. An event never makes anyone {module.title}{" "}
        can message who was not there already. One that cannot go is skipped, and the delivery log says why.
      </p>
      {chosen.length === 0 ? (
        <p className="mb-4 text-muted-foreground">No events go to {module.title}.</p>
      ) : (
        <Table className="mb-4">
          <TableHeader>
            <TableRow>
              <TableHead>Event</TableHead>
              <TableHead>Arrives as</TableHead>
              <TableHead className="w-0">
                <span className="sr-only">More</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {chosen.map(([k, r]) => (
              <TableRow key={k}>
                <TableCell className="font-mono text-[13px]">{k}</TableCell>
                <TableCell>
                  <SavedInput
                    saved={r.as ?? ""}
                    placeholder={k}
                    disabled={!edit}
                    aria-label={`Name ${k} arrives as`}
                    className="h-8 font-mono text-[13px]"
                    onSave={(text) => {
                      const as = text.trim();
                      if (as === (r.as ?? "")) return;
                      const { as: _old, ...rest } = r;
                      set(k, as ? { ...rest, as } : rest);
                    }}
                  />
                </TableCell>
                <TableCell>
                  {edit && (
                    <Button variant="ghost" size="sm" onClick={() => set(k, null)} aria-label={`Stop sending ${k}`}>
                      Remove
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {edit && (
        <EventPicker
          label="Event to send"
          placeholder="Add an event"
          value=""
          onChange={(k) => set(k, {})}
          exclude={chosen.map(([k]) => k)}
          className="w-full max-w-md"
        />
      )}
    </section>
  );
}
