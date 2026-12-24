import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { factName, useHere, type Here } from "@/lib/insights";
import { plural } from "@/lib/format";

// B321: how many are on the site now, and a look at what they are at. Nothing when nobody is.
export function HereNow() {
  const h = useHere().data;
  if (!h?.people) return null;
  const list = (title: string, xs: Here["pages"], name: (v: string | null) => string) => (
    <div>
      <p className="mb-1.5 font-medium">{title}</p>
      <ul className="grid gap-1">
        {xs.map((x) => (
          <li key={x.name} className="flex justify-between gap-4 text-muted-foreground">
            <span className="truncate">{name(x.name)}</span>
            <span className="tabular-nums text-foreground">{x.people}</span>
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-2 rounded-sm text-sm font-medium outline-none hover:underline hover:underline-offset-4 focus-visible:ring-[3px] focus-visible:ring-ring/50 print:hidden"
        >
          <span aria-hidden className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-flow opacity-60 motion-reduce:hidden" />
            <span className="relative inline-flex size-2 rounded-full bg-flow" />
          </span>
          {plural(h.people, "person", "people")} on your site now
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label="On your site now" align="start" className="grid w-72 gap-4 text-sm">
        {list("Looking at", h.pages, (v) => factName("page", v))}
        {list("Came by", h.channels, (v) => factName("channel", v))}
        {list("From", h.countries, (v) => factName("country", v))}
      </PopoverContent>
    </Popover>
  );
}
