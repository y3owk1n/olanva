import type { EventRow } from "@/lib/api";
import { money, productName } from "@/lib/insights";
import { cn } from "@/lib/utils";

// A known person by their id, anyone else as a short visitor tag.
export const who = (e: { userId?: string | null; anonymousId?: string | null }) =>
  e.userId ? e.userId : e.anonymousId ? `Visitor ${e.anonymousId.slice(-4)}` : "Unknown";

// What an event was about, in a few words: the page, the products, the money.
export function About({ e }: { e: EventRow }) {
  const names = [...new Set(e.products.map(productName))];
  const text = e.page ?? (names.length > 2 ? `${names[0]} and ${names.length - 1} more` : names.join(" and "));
  const paid =
    e.value !== null && /^(Order Completed|Order Refunded|Checkout Started|Deal Won)$/.test(e.name ?? "")
      ? money(e.value, e.currency)
      : null;
  if (!text && !paid && !e.came) return null;
  return (
    <span className="truncate font-normal text-muted-foreground">
      {text}
      {e.came && `${text ? ", " : ""}from ${[e.came.channel, e.came.campaign].filter(Boolean).join(", ")}`}
      {paid && <span className={cn("text-foreground", text && "ml-2")}>{paid}</span>}
    </span>
  );
}
// Who did it.
export const called = (e: EventRow) => e.person ?? who(e);
