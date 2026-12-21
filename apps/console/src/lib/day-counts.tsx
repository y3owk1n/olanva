import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const dayFmt = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });
const fmt = (day: string) => dayFmt.format(new Date(`${day}T00:00:00Z`));

// A small bar for each UTC day, oldest first. Hover a bar for its count.
export function DayCounts({ days, label = "Per day" }: { days: { day: string; count: number }[]; label?: string }) {
  const most = Math.max(1, ...days.map((d) => d.count));
  return (
    <div className="mt-2 w-full max-w-xs">
      <ol aria-label={label} className="flex h-8 items-end gap-0.5">
        {days.map((d) => (
          <li key={d.day} className="flex h-full flex-1 items-end">
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="flex h-full w-full items-end" tabIndex={0}>
                  <span className={`w-full rounded-t-sm ${d.count ? "bg-foreground/55" : "bg-border"}`} style={{ height: d.count ? `${Math.max(12, (d.count / most) * 100)}%` : 2 }} />
                  <span className="sr-only">
                    {fmt(d.day)}: {d.count}
                  </span>
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {fmt(d.day)}: {d.count}
              </TooltipContent>
            </Tooltip>
          </li>
        ))}
      </ol>
      {days.length > 0 && (
        <p aria-hidden className="mt-1 flex justify-between text-[11px] text-muted-foreground">
          <span>{fmt(days[0]!.day)}</span>
          <span>{fmt(days.at(-1)!.day)}</span>
        </p>
      )}
    </div>
  );
}
