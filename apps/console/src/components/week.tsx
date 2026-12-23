import type { HealthDay } from "@/lib/api";
import { count } from "@/lib/format";
import { cn } from "@/lib/utils";

// Labels come from the API as they are (B129). Only their colour is decided here.
export function tone(status: string): string {
  if (status === "dead" || status === "failed") return "bg-fault";
  if (status === "pending" || status === "retrying") return "bg-caution";
  if (status === "unconfirmed") return "bg-caution/50";
  if (status === "skipped") return "bg-[repeating-linear-gradient(135deg,var(--input)_0_3px,transparent_3px_6px)]";
  return "bg-flow";
}

// A tool's week: what got there, what failed, and what was held back, a column a day.
export function Week({ days, small = false }: { days: HealthDay[]; small?: boolean }) {
  const top = Math.max(1, ...days.map((d) => d.sent + d.failed + d.skipped + d.waiting));
  const name = (d: string) => new Intl.DateTimeFormat("en", { weekday: "short" }).format(new Date(`${d}T12:00:00`));
  const part = (n: number, tone: string) =>
    n ? <span className={`block w-full ${tone}`} style={{ height: `${(n / top) * 100}%`, minHeight: 2 }} /> : null;
  return (
    <ol
      aria-label="The last 7 days"
      className={cn("flex items-end", small ? "gap-1 max-sm:hidden" : "ml-auto gap-1.5")}
    >
      {days.map((d) => {
        const says =
          [
            d.sent && `${count(d.sent)} sent`,
            d.failed && `${count(d.failed)} failed`,
            d.skipped && `${count(d.skipped)} skipped`,
            d.waiting && `${count(d.waiting)} waiting`,
          ]
            .filter(Boolean)
            .join(", ") || "nothing";
        return (
          <li
            key={d.day}
            className={cn("grid justify-items-center gap-1", !small && "w-7")}
            title={`${name(d.day)}: ${says}`}
          >
            <span
              className={cn(
                "flex flex-col justify-end gap-px overflow-hidden rounded-t-xs",
                small ? "h-6 w-2" : "h-9 w-3.5",
              )}
            >
              {d.sent + d.failed + d.skipped + d.waiting === 0 && <span className="block h-px w-full bg-border" />}
              {part(d.skipped, tone("skipped"))}
              {part(d.waiting, "bg-caution")}
              {part(d.failed, "bg-fault")}
              {part(d.sent, "bg-flow")}
            </span>
            {!small && (
              <span className="text-[11px] leading-none text-muted-foreground" aria-hidden>
                {name(d.day).slice(0, 2)}
              </span>
            )}
            <span className="sr-only">
              {name(d.day)}, {says}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
