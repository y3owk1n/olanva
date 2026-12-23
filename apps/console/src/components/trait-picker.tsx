import { useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { get } from "@/lib/api";
import { plural } from "@/lib/format";
import { traitName } from "@/lib/rule-words";
import { cn } from "@/lib/utils";
import { useWorkspace } from "@/lib/workspace";

// values: the few a trait has, when it has only a few.
export type KnownTrait = { name: string; people: number; values: string[] | null };
export function useTraits() {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["trait-names", path],
    queryFn: () => get<{ traits: KnownTrait[] }>(`${path}/trait-names`).then((r) => r.traits),
    staleTime: 60_000,
  });
}
const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// What is known about people, picked and never typed (B226).
export function TraitPicker({
  value,
  onChange,
  label,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const known = useTraits();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={label}
          className={cn("justify-between bg-card font-normal", className)}
        >
          <span className={cn("truncate", !value && "text-muted-foreground")}>
            {value ? title(traitName(value)) : "Choose a detail"}
          </span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-0" align="start">
        <Command label="Search details">
          <CommandInput placeholder="Search what you know" />
          <CommandList>
            <CommandEmpty className="px-3 py-4 text-sm text-muted-foreground">
              {known.isPending
                ? "Loading."
                : "Nothing by that name yet. Details come from forms, your CRM and your warehouse."}
            </CommandEmpty>
            <CommandGroup>
              {(known.data ?? []).map((t) => (
                <CommandItem
                  key={t.name}
                  value={`${traitName(t.name)} ${t.name}`}
                  onSelect={() => (onChange(t.name), setOpen(false))}
                  className="gap-2"
                >
                  <Check className={cn("shrink-0", value === t.name ? "opacity-100" : "opacity-0")} />
                  <span className="min-w-0 flex-1 truncate">{title(traitName(t.name))}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{plural(t.people, "person", "people")}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
