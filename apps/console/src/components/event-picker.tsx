import { useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

// Pick a known event name, or type a new one.
export function EventPicker({ value, onChange, events, label, placeholder = "Choose an event", className }: { value: string; onChange: (v: string) => void; events: string[]; label: string; placeholder?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const typed = q.trim();
  // Filtered here so a new name always comes first.
  const shown = events.filter((e) => e.toLowerCase().includes(typed.toLowerCase()));
  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
    setQ("");
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" role="combobox" aria-expanded={open} aria-label={label} className={cn("justify-between bg-card font-normal", className)}>
          <span className={cn("truncate", !value && "text-muted-foreground")}>{value || placeholder}</span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder="Search or type a name" value={q} onValueChange={setQ} />
          <CommandList>
            <CommandEmpty>No events yet. Type a name.</CommandEmpty>
            {typed && !events.includes(typed) && (
              <CommandGroup>
                <CommandItem value={`new ${typed}`} onSelect={() => pick(typed)}>
                  Use "{typed}"
                </CommandItem>
              </CommandGroup>
            )}
            {shown.length > 0 && (
              <CommandGroup heading="Known events">
                {shown.map((e) => (
                  <CommandItem key={e} value={e} onSelect={() => pick(e)}>
                    {e}
                    <Check className={cn("ml-auto", value === e ? "opacity-100" : "opacity-0")} />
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
