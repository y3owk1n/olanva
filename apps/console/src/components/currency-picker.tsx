import { useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { currencyName } from "@/lib/money";
import { cn } from "@/lib/utils";

const OFTEN = ["USD", "EUR", "GBP", "AUD", "CAD", "SGD", "MYR", "INR", "JPY"];
const REST = Intl.supportedValuesOf("currency").filter((c) => !OFTEN.includes(c));

// none: what choosing no currency means, where that is a choice.
export function CurrencyPicker({
  id,
  label,
  value,
  onChange,
  disabled = false,
  none,
  short = false,
  className,
}: {
  id?: string;
  label?: string;
  value: string | null;
  onChange: (c: string | null) => void;
  disabled?: boolean;
  none?: string;
  short?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const pick = (c: string | null) => {
    setOpen(false);
    if (c !== value) onChange(c);
  };
  const row = (c: string) => (
    <CommandItem key={c} value={`${currencyName(c)} ${c}`} onSelect={() => pick(c)}>
      <span className="w-10 shrink-0 font-medium">{c}</span>
      <span className="truncate">{currencyName(c)}</span>
      <Check className={cn("ml-auto", value === c ? "" : "opacity-0")} />
    </CommandItem>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          id={id}
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={label}
          disabled={disabled}
          className={cn("justify-between bg-card font-normal", short ? "w-24" : "w-full sm:w-80", className)}
        >
          <span className={cn("truncate", !value && "text-muted-foreground")}>
            {value ? (short ? value : `${currencyName(value)} (${value})`) : (none ?? "Choose a currency")}
          </span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Currencies" className="w-80 p-0" align="start">
        <Command label="Search currencies">
          <CommandInput placeholder="Search currencies" />
          <CommandList>
            <CommandEmpty>No currency by that name.</CommandEmpty>
            {none && (
              <CommandGroup>
                <CommandItem value={none} onSelect={() => pick(null)}>
                  {none}
                  <Check className={cn("ml-auto", value ? "opacity-0" : "")} />
                </CommandItem>
              </CommandGroup>
            )}
            <CommandGroup heading="Used most">{OFTEN.map(row)}</CommandGroup>
            <CommandGroup heading="All">{REST.map(row)}</CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
