import type { Source } from "@/lib/api";
import { ago, count } from "@/lib/format";
import { money } from "@/lib/insights";
import { cn } from "@/lib/utils";

export function Activity({ s, className }: { s: Source; className?: string }) {
  if (s.pausedAt) return <span className={cn("text-draft", className)}>Paused</span>;
  if (s.cost)
    return (
      <span className={cn("flex items-center gap-1.5", className)}>
        <span
          className={cn(
            "size-2 rounded-full",
            s.cost.error ? "bg-fault" : s.cost.readAt ? "bg-flow" : "bg-muted-foreground/40",
          )}
        />
        {s.cost.error ? (
          "Needs a look"
        ) : s.cost.spend ? (
          <span>
            {money(s.cost.spend, s.cost.currency)} <span className="text-muted-foreground">in 30 days</span>
          </span>
        ) : (
          <span className="text-muted-foreground">
            {s.cost.readAt ? "No spend in 30 days" : "Reading for the first time"}
          </span>
        )}
      </span>
    );
  if (s.asks) return <span className={cn("text-muted-foreground", className)}>Asks visitors</span>;
  if (s.page)
    return (
      <span className={cn("flex items-center gap-1.5", className)}>
        <span className={cn("size-2 rounded-full", s.page.month ? "bg-flow" : "bg-muted-foreground/40")} />
        {s.page.month ? (
          <span>
            {count(s.page.month)} <span className="text-muted-foreground">in 30 days</span>
          </span>
        ) : (
          <span className="text-muted-foreground">{s.page.at ? "None in 30 days" : "None yet"}</span>
        )}
      </span>
    );
  if (!s.lastEventAt)
    return (
      <span className={cn("text-muted-foreground", className)}>
        {s.everSent ? "Quiet for over a week" : s.type === "browser" ? "Not set up yet" : "Nothing yet"}
      </span>
    );
  return (
    <span className={cn("flex items-center gap-1.5", className)}>
      <span className={cn("size-2 rounded-full", s.lastDay > 0 ? "bg-flow" : "bg-muted-foreground/40")} />
      {s.lastDay > 0 ? (
        <span>
          {count(s.lastDay)} {s.lastDay === 1 ? "event" : "events"}{" "}
          <span className="text-muted-foreground">in the last day</span>
        </span>
      ) : (
        <span className="text-muted-foreground">Last event {ago(s.lastEventAt)}</span>
      )}
    </span>
  );
}
