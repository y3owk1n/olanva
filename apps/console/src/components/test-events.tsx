import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { About, called } from "@/components/event-about";
import { useEventNames } from "@/components/event-picker";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { get, type EventRow } from "@/lib/api";
import { ago, eventLabel, plural } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useWorkspace } from "@/lib/workspace";

const ALL = "__all";
// The most a test takes at once.
const MOST = 20;

// B127: real events to test with, ticked from the latest ones. With none ticked, the test picks.
export function TestEvents({ picked, onChange }: { picked: string[]; onChange: (ids: string[]) => void }) {
  const { path } = useWorkspace();
  const [name, setName] = useState(ALL);
  const known = (useEventNames().data ?? []).filter((n) => n.count > 0);
  const q = useQuery({
    queryKey: ["test-events", path, name],
    queryFn: () =>
      get<{ events: EventRow[] }>(
        `${path}/events?${new URLSearchParams({ limit: "30", ...(name === "type:page" ? { type: "page" } : name !== ALL && { name }) })}`,
      ).then((r) => r.events.filter((e) => e.type === "track" || e.type === "page")),
    placeholderData: keepPreviousData,
  });
  const full = picked.length >= MOST;
  return (
    <div className="mt-2 grid gap-2">
      <Select value={name} onValueChange={setName}>
        <SelectTrigger aria-label="Show" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>The latest events</SelectItem>
          <SelectItem value="type:page">Page views</SelectItem>
          {known.map((n) => (
            <SelectItem key={n.name} value={n.name}>
              {n.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!q.data ? (
        <Skeleton className="h-40 rounded-lg" />
      ) : q.data.length === 0 ? (
        <p className="rounded-lg border px-3 py-4 text-sm text-muted-foreground">Nothing has come in yet.</p>
      ) : (
        <ul
          aria-label="Events to test with"
          className={cn(
            "max-h-72 divide-y overflow-y-auto rounded-lg border transition-opacity duration-200",
            q.isPlaceholderData && "opacity-60",
          )}
        >
          {q.data.map((e) => {
            const on = picked.includes(e.eventId);
            return (
              <li key={`${e.eventId} ${e.source}`}>
                <label className="flex cursor-pointer items-start gap-2.5 px-3 py-2 text-sm transition-colors duration-150 hover:bg-accent/50 has-checked:bg-accent has-disabled:cursor-default has-disabled:opacity-60">
                  <Checkbox
                    className="mt-0.5"
                    checked={on}
                    disabled={!on && full}
                    onCheckedChange={(v) =>
                      onChange(v ? [...picked, e.eventId] : picked.filter((x) => x !== e.eventId))
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex gap-1.5">
                      <span className="shrink-0 font-medium">{eventLabel(e)}</span> <About e={e} />
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {called(e)}, {ago(e.receivedAt)}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <p className="flex min-h-7 items-center justify-between gap-3 text-xs text-muted-foreground" aria-live="polite">
        {picked.length
          ? `${plural(picked.length, "event")} chosen${full ? ", the most at once" : ""}`
          : "With none chosen, the five latest it takes go."}
        {picked.length > 0 && (
          <Button type="button" variant="ghost" size="sm" className="h-7" onClick={() => onChange([])}>
            Clear
          </Button>
        )}
      </p>
    </div>
  );
}
