import { useState, type FormEvent } from "react";
import { CalendarDays } from "lucide-react";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { asked, NAMED, RANGES, spanOf } from "@/lib/insights";
import { cn } from "@/lib/utils";

const DAY = 86_400_000;

// The time everything on a page is for: a tap for the usual ones, and any days behind the calendar (B319).
// against is given where the numbers can be put beside last year's, and there are any (B336).
export function RangePicker({
  days,
  onChange,
  against,
}: {
  days: string;
  onChange: (d: string) => void;
  against?: { year: boolean; onChange: (year: boolean) => void } | undefined;
}) {
  const [open, setOpen] = useState(false);
  const own = !(days in RANGES);
  const q = asked(days);
  const today = new Date().toLocaleDateString("en-CA");
  const name = NAMED[days] ?? (q["from"] ? spanOf({ days: 2, from: q["from"], to: q["to"]! }) : "Dates");
  const pick = (d: string) => {
    setOpen(false);
    onChange(d);
  };
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    // Either way round means the same days.
    const [a, b] = [String(f.get("from")), String(f.get("to"))].sort();
    pick(`${a}.${b}`);
  }
  return (
    <div className="flex items-center gap-1.5">
      <Tabs value={own ? "" : days} onValueChange={onChange}>
        <TabsList aria-label="Time to show">
          {Object.entries(RANGES).map(([k, label]) => (
            <TabsTrigger key={k} value={k}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant={own ? "secondary" : "ghost"}
            aria-label={own ? `Dates, ${name}` : "Other dates"}
            className={cn("gap-1.5 px-2.5", !own && "text-muted-foreground")}
          >
            <CalendarDays /> {own && name}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-72">
          <div className="grid grid-cols-2 gap-1.5">
            {Object.entries(NAMED).map(([k, label]) => (
              <Button key={k} variant={days === k ? "secondary" : "outline"} size="sm" onClick={() => pick(k)}>
                {label}
              </Button>
            ))}
          </div>
          <form onSubmit={submit} className="mt-4 grid gap-3 border-t pt-4">
            <div className="grid grid-cols-2 gap-2">
              <TextField
                label="From"
                name="from"
                type="date"
                max={today}
                defaultValue={q["from"] ?? new Date(Date.now() - 13 * DAY).toLocaleDateString("en-CA")}
                required
                className="px-2 text-sm"
              />
              <TextField
                label="To"
                name="to"
                type="date"
                max={today}
                defaultValue={q["to"] ?? today}
                required
                className="px-2 text-sm"
              />
            </div>
            <Button type="submit" size="sm" className="justify-self-end">
              Show these days
            </Button>
          </form>
          {against && (
            <div className="mt-4 border-t pt-4">
              <p className="mb-2 text-sm text-muted-foreground">Compare with</p>
              <div className="grid grid-cols-2 gap-1.5">
                {[false, true].map((y) => (
                  <Button
                    key={String(y)}
                    variant={against.year === y ? "secondary" : "outline"}
                    size="sm"
                    aria-pressed={against.year === y}
                    onClick={() => (setOpen(false), against.onChange(y))}
                  >
                    {y ? "Last year" : "The time before"}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
