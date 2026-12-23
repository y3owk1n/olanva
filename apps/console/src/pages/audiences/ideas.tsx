import { Plus } from "lucide-react";
import { useEventNames } from "@/components/event-picker";
import { useWorkspace } from "@/lib/workspace";
import { type Line, blankEvent } from "@/pages/audiences/lines";

// A rule that comes filled in, from Journeys or an idea.
export type Seed = { name: string; lines: Line[] };

export const rule = (name: string, did: string, not: string, days: string, notDays = days, n = "1"): Seed => ({
  name,
  lines: [
    { ...blankEvent, event: did, days, n, measure: n === "1" ? "once" : "atLeast" },
    ...(not ? [{ ...blankEvent, not: true, event: not, days: notDays }] : []),
  ],
});

// B253: audiences worth having, for each way of selling, in a marketer's words.
const IDEAS: { side: "shop" | "leads"; why: string; seed: Seed }[] = [
  {
    side: "shop",
    why: "Remind them what they left",
    seed: rule("Left a cart", "Product Added", "Order Completed", "7"),
  },
  {
    side: "shop",
    why: "Close to buying, one nudge away",
    seed: rule("Started checkout, didn't buy", "Checkout Started", "Order Completed", "14"),
  },
  {
    side: "shop",
    why: "Win them back before they forget you",
    seed: rule("Haven't bought in a month", "Order Completed", "Order Completed", "90", "30"),
  },
  {
    side: "shop",
    why: "Your best customers, and who to find more of",
    seed: rule("Bought twice or more", "Order Completed", "", "90", "90", "2"),
  },
  {
    side: "shop",
    why: "Curious, but nothing caught them yet",
    seed: rule("Looked, never added", "Product Viewed", "Product Added", "30"),
  },
  {
    side: "leads",
    why: "Keep them warm while sales gets to them",
    seed: rule("Leads not qualified yet", "Lead Created", "Lead Qualified", "60"),
  },
  {
    side: "leads",
    why: "Help your team close, with proof and stories",
    seed: rule("Qualified, not a customer yet", "Lead Qualified", "Deal Won", "90"),
  },
  {
    side: "leads",
    why: "Leave them out of ads, or find more like them",
    seed: rule("Customers", "Deal Won", "", "90"),
  },
];

export function Ideas({ taken, onPick }: { taken: string[]; onPick: (s: Seed) => void }) {
  const { ws } = useWorkspace();
  const known = useEventNames();
  // Only what can hold someone: its events arrive, and nobody made it already.
  const arrives = new Set((known.data ?? []).filter((e) => e.count > 0).map((e) => e.name));
  const ideas = IDEAS.filter(
    (i) =>
      (ws.kind === "both" || ws.kind === i.side) &&
      !taken.includes(i.seed.name) &&
      i.seed.lines.every((l) => l.kind === "event" && (l.not || arrives.has(l.event))),
  ).slice(0, 6);
  if (!ideas.length) return null;
  return (
    <section aria-labelledby="ideas" className="mt-10">
      <h2 id="ideas" className="text-xl font-semibold">
        Ideas for you
      </h2>
      <p className="mt-1 mb-4 text-sm text-muted-foreground">
        From what your visitors already do. Open one to see who&apos;s in it.
      </p>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {ideas.map((i) => (
          <li key={i.seed.name}>
            <button
              type="button"
              onClick={() => onPick(i.seed)}
              className="group flex h-full w-full items-start gap-3 rounded-xl border bg-card p-4 text-left outline-none transition-[border-color,transform] duration-150 ease-out hover:border-foreground/30 focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.985]"
            >
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{i.seed.name}</span>
                <span className="mt-0.5 block text-sm text-muted-foreground">{i.why}</span>
              </span>
              <Plus
                className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-colors duration-150 group-hover:text-foreground"
                aria-hidden
              />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
