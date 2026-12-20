const dayFmt = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });

// A count for each UTC day, oldest first.
export function DayCounts({ days, label = "Per day" }: { days: { day: string; count: number }[]; label?: string }) {
  return (
    <ol aria-label={label} className="mt-3 flex flex-wrap gap-1.5">
      {days.map((d) => (
        <li key={d.day} className="min-w-16 rounded-sm bg-secondary px-2 py-1 text-center text-xs tabular-nums">
          <span className="block text-muted-foreground">{dayFmt.format(new Date(`${d.day}T00:00:00Z`))}</span>
          {d.count}
        </li>
      ))}
    </ol>
  );
}
