import type { LucideIcon } from "lucide-react";
import { MARKS } from "@/lib/marks";
import { cn } from "@/lib/utils";

// Whose mark a tool, an app or an ad platform carries, where its name isn't the mark's own.
const OF: Record<string, string> = {
  google: "googleads",
  ga4: "googleanalytics",
  bigquery: "googlebigquery",
  postgres: "postgresql",
};
export function markOf(name: string) {
  const vendor = name.replace(/-(audiences|ads-spend|ads|ad|forms|business|results|people|lead-forms|spend)$/, "");
  return MARKS[OF[vendor] ?? vendor];
}
// Too light to be drawn on white, so these fill their tile.
const LIGHT = new Set(["#fffc00", "#ffcc01"]);
// As dark as the words beside them, so they take the words' own colour and can be seen at night.
const INK = new Set(["#000000", "#241c15"]);
// "Customer.io" is Cu, "Microsoft Ads" is Mi.
const initials = (title: string) =>
  title
    .replace(/[^\p{L}\p{N}]/gu, "")
    .slice(0, 2)
    .replace(/^./, (x) => x.toUpperCase());

// The mark alone, beside a word. plain takes the text's colour, as on a dark button.
export function Mark({ name, plain = false, className }: { name: string; plain?: boolean; className?: string }) {
  const m = markOf(name);
  if (!m) return null;
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={cn("size-4 shrink-0", className)}
      fill={plain || LIGHT.has(m.color) || INK.has(m.color) ? "currentColor" : m.color}
    >
      <path d={m.path} />
    </svg>
  );
}

// A tool on a tile: its mark, else the icon for things with no brand, else its initials.
export function Logo({
  name,
  title,
  icon: Icon,
  className,
}: {
  name: string | undefined;
  title?: string | undefined;
  icon?: LucideIcon | undefined;
  className?: string;
}) {
  const m = name ? markOf(name) : undefined;
  const light = m && LIGHT.has(m.color);
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-9 shrink-0 place-items-center rounded-lg border bg-card text-muted-foreground",
        m && !light && "bg-white",
        className,
      )}
      style={light ? { backgroundColor: m.color, borderColor: "transparent" } : undefined}
    >
      {m ? (
        <svg viewBox="0 0 24 24" className="size-[54%]" fill={light ? "#18181b" : m.color}>
          <path d={m.path} />
        </svg>
      ) : Icon ? (
        <Icon className="size-[48%]" strokeWidth={2} />
      ) : (
        <span className="text-[0.8em] leading-none font-semibold tracking-tight text-foreground">
          {initials(title ?? name ?? "?")}
        </span>
      )}
    </span>
  );
}
