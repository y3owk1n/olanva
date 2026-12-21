import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { get } from "@/lib/api";
import { CALLS, count, keyLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useWorkspace } from "@/lib/workspace";

export type KnownEvent = { name: string; count: number; lastSeenAt: string | null; planned: boolean; codeless: boolean; standard: boolean };

// B226: what arrived in the last 30 days, and what the plan and codeless rules name.
export function useEventNames() {
  const { path } = useWorkspace();
  return useQuery({ queryKey: ["event-names", path], queryFn: () => get<{ events: KnownEvent[] }>(`${path}/event-names`).then((r) => r.events), staleTime: 60_000 });
}

// Pick an event the workspace knows. A new one is named where it is made, so a typo can't slip in.
// calls also offers page views and identifies, for rules keyed on the call. exclude hides those already listed.
export function EventPicker({ value, onChange, label, placeholder = "Choose an event", className, calls = false, exclude = [] }: { value: string; onChange: (v: string) => void; label: string; placeholder?: string; className?: string; calls?: boolean; exclude?: string[] }) {
  const [open, setOpen] = useState(false);
  const known = useEventNames();
  const events = (known.data ?? []).filter((e) => !exclude.includes(e.name));
  const kinds = calls ? Object.entries(CALLS).filter(([k]) => !exclude.includes(k)) : [];
  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" role="combobox" aria-expanded={open} aria-label={label} className={cn("justify-between bg-card font-normal", className)}>
          <span className={cn("truncate", !value && "text-muted-foreground")}>{value ? keyLabel(value) : placeholder}</span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search events" aria-label="Search events" />
          <CommandList>
            <CommandEmpty className="px-3 py-4 text-sm text-muted-foreground">
              {known.isPending ? (
                "Loading events."
              ) : (
                "No event by that name. A new one is added in Codeless events or the Tracking plan."
              )}
            </CommandEmpty>
            {events.length > 0 && (
              <CommandGroup>
                {events.map((e) => (
                  <CommandItem key={e.name} value={e.name} onSelect={() => pick(e.name)} className="gap-2">
                    <Check className={cn("shrink-0", value === e.name ? "opacity-100" : "opacity-0")} />
                    <span className="min-w-0 flex-1 truncate">{e.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{e.count ? `${count(e.count)} in 30 days` : "None yet"}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {kinds.length > 0 && (
              <CommandGroup heading="Not named events">
                {kinds.map(([k, words]) => (
                  <CommandItem key={k} value={words} onSelect={() => pick(k)} className="gap-2">
                    <Check className={cn("shrink-0", value === k ? "opacity-100" : "opacity-0")} />
                    {words}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
