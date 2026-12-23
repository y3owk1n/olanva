import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const dayFmt = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });
const fmt = (day: string) => dayFmt.format(new Date(`${day}T00:00:00Z`));

// A small bar for each UTC day, oldest first. Hover a bar for its count.
export function DayCounts({
  days,
  label = "Per day",
  title,
}: {
  days: { day: string; count: number }[];
  label?: string;
  title?: string;
}) {
  const most = Math.max(1, ...days.map((d) => d.count));
  const total = days.reduce((n, d) => n + d.count, 0);
  return (
    <div className="mt-2 w-fit min-w-20 max-w-xs">
      {title && (
        <p className="mb-1.5 text-sm">
          {title} <span className="text-muted-foreground">{total}</span>
        </p>
      )}
      <ol aria-label={label} className="flex h-8 items-end gap-0.5">
        {days.map((d) => (
          <li key={d.day} className="flex h-full w-3 min-w-0.5 shrink items-end">
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="flex h-full w-full items-end" tabIndex={0}>
                  <span
                    className={`w-full rounded-t-sm ${d.count ? "bg-foreground/55" : "bg-border"}`}
                    style={{ height: d.count ? `${Math.max(12, (d.count / most) * 100)}%` : 2 }}
                  />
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
        <p aria-hidden className="mt-1 flex justify-between gap-2 text-[11px] whitespace-nowrap text-muted-foreground">
          <span>{fmt(days[0]!.day)}</span>
          {days.length > 3 && <span>{fmt(days.at(-1)!.day)}</span>}
        </p>
      )}
    </div>
  );
}
