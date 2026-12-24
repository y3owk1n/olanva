import { useQueryClient } from "@tanstack/react-query";
import { Check, ChevronsUpDown } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Field, FieldLabel } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { type Source, call } from "@/lib/api";
import { cn } from "@/lib/utils";
import { can, showError, useWorkspace } from "@/lib/workspace";
import { Panel } from "@/pages/sources/panel";

// Every two-letter code the browser can name, less the ones that are not places with phones.
const REGIONS = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

const NOT_COUNTRIES = new Set(["CP", "DG", "EA", "EU", "EZ", "IC", "QO", "TA", "UN", "XA", "XB", "ZZ"]);

const COUNTRIES = (() => {
  const out: { code: string; name: string }[] = [];
  const A = 65;
  for (let i = 0; i < 26; i++)
    for (let j = 0; j < 26; j++) {
      const code = String.fromCharCode(A + i, A + j);
      const name = NOT_COUNTRIES.has(code) ? undefined : REGIONS.of(code);
      // Old aliases such as UK name the same place as GB. The first code wins.
      if (name && name !== code && !out.some((c) => c.name === name)) out.push({ code, name });
    }
  return out.sort((a, b) => a.name.localeCompare(b.name));
})();

const countryName = (c: string) => REGIONS.of(c) ?? c;

// B45: the country a local phone number is read as, so ad platforms can match it.
export function PhoneCountry({ source }: { source: Source }) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  async function pick(c: string | null) {
    setOpen(false);
    if (c === source.country) return;
    try {
      await call("PATCH", `${path}/sources/${source.id}`, { country: c });
      toast.success(
        c
          ? `Local numbers from ${source.name} are read as ${countryName(c)}`
          : `${source.name} sends only numbers with a country code`,
      );
    } catch (err) {
      showError(err);
    }
    await qc.invalidateQueries({ queryKey: ["sources", path] });
  }
  const none = "None. Only numbers with a country code";
  return (
    <Panel
      id="phones"
      title="Phone numbers"
      lede="Ad platforms match a phone number only with its country code, like +1 415 555 0107. A number typed without one, like (415) 555-0107, is read as this country."
    >
      <Field>
        <FieldLabel htmlFor="phone-country">Country for local numbers</FieldLabel>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              id="phone-country"
              variant="outline"
              role="combobox"
              aria-expanded={open}
              disabled={!can(ws, "manage")}
              className="w-full justify-between font-normal sm:w-80"
            >
              <span className="truncate">{source.country ? countryName(source.country) : none}</span>
              <ChevronsUpDown className="opacity-50" />
            </Button>
          </PopoverTrigger>
          <PopoverContent aria-label="Countries" className="w-(--radix-popover-trigger-width) p-0" align="start">
            <Command label="Search countries">
              <CommandInput placeholder="Search countries" />
              <CommandList>
                <CommandEmpty>No country by that name.</CommandEmpty>
                <CommandGroup>
                  <CommandItem value="none only with a country code" onSelect={() => pick(null)}>
                    {none}
                    <Check className={cn("ml-auto", source.country ? "opacity-0" : "")} />
                  </CommandItem>
                  {COUNTRIES.map((c) => (
                    <CommandItem key={c.code} value={`${c.name} ${c.code}`} onSelect={() => pick(c.code)}>
                      {c.name}
                      <Check className={cn("ml-auto", source.country === c.code ? "" : "opacity-0")} />
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </Field>
    </Panel>
  );
}
