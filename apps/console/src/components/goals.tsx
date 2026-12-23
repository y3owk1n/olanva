import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CircleAlert, Target, TrendingDown } from "lucide-react";
import { toast } from "sonner";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useAsked } from "@/lib/asked";
import { call, get } from "@/lib/api";
import { plural } from "@/lib/format";
import {
  goalValue,
  isCost,
  isMoney,
  MEASURES,
  money,
  sideOf,
  useGoals,
  type Goal,
  type Measure,
  type Side,
} from "@/lib/insights";
import { cn } from "@/lib/utils";
import { can, showError, useWorkspace } from "@/lib/workspace";

const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const LABEL: Record<Measure, string> = {
  sales: "Sales",
  orders: "Orders",
  leads: "Leads",
  won: "Won revenue",
  order_cost: "Ad cost for each order",
  lead_cost: "Ad cost for each lead",
};
const ASK: Record<Measure, string> = {
  ...LABEL,
  order_cost: "The most an order may cost you in ads",
  lead_cost: "The most a lead may cost you in ads",
};

// B333: this month against what was wanted of it. A goal is of the whole business, so it isn't shown
// beside numbers narrowed to a part.
export function Goals({ view }: { view: Side }) {
  const { ws } = useWorkspace();
  const list = (useGoals().data ?? []).filter((g) => sideOf(g.measure) === view);
  if (!list.length) return null;
  const left = list[0]!.daysLeft;
  return (
    <section aria-labelledby="goals" className="mb-6 rounded-xl border bg-card p-5 md:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="goals" className="text-xl font-semibold">
          This month&apos;s goals
        </h2>
        <div className="flex items-baseline gap-3 text-sm text-muted-foreground">
          {left ? `${plural(left, "day")} left after today` : "The last day"}
          {can(ws, "edit") && <SetGoals trigger="Change" />}
        </div>
      </div>
      <ul className="mt-4 grid gap-x-10 gap-y-6 md:grid-cols-2">
        {list.map((g) => (
          <One key={g.measure} g={g} />
        ))}
      </ul>
    </section>
  );
}

function One({ g }: { g: Goal }) {
  const cost = isCost(g.measure);
  const part = Math.min(1, (g.now ?? 0) / g.amount);
  // Where it would be today on its way to just the goal.
  const due = g.heading && g.now ? Math.min(1, g.now / g.heading) : null;
  const bad = g.state === "behind";
  const Icon = g.state === "met" ? Check : bad ? (cost ? CircleAlert : TrendingDown) : undefined;
  const says = cost
    ? g.now === null
      ? "Too few sales from ads yet to say."
      : bad
        ? "Over what you wanted to pay."
        : g.now > g.amount
          ? "A little over what you wanted to pay."
          : "Within what you wanted to pay."
    : g.state === "met"
      ? "Reached."
      : g.state === "early"
        ? "Too early in the month to say."
        : `Heading for ${goalValue(g, g.heading!)}, ${bad ? "short of the goal" : "on track"}.`;
  return (
    <li>
      <p className="text-sm text-muted-foreground">{LABEL[g.measure]}</p>
      <p className="tabular-nums">
        <span className="font-display text-2xl font-semibold">
          {g.now === null ? "Not known" : goalValue(g, g.now)}
        </span>{" "}
        <span className="text-muted-foreground">
          {cost ? "at most" : "of"} {goalValue(g, g.amount)}
        </span>
      </p>
      <div
        role="img"
        aria-label={`${Math.round(part * 100)}% of the goal`}
        className="relative mt-2 h-2 rounded-full bg-secondary"
      >
        <div
          className={cn("h-full rounded-full", bad ? "bg-caution" : "bg-flow")}
          style={{ width: `${part * 100}%` }}
        />
        {!cost && due !== null && g.state !== "met" && (
          <div
            title="Where today would be, on the way to the goal"
            className="absolute -top-1 h-4 w-0.5 rounded-full bg-foreground"
            style={{ left: `${due * 100}%` }}
          />
        )}
      </div>
      <p className="mt-2 flex items-center gap-1.5 text-sm">
        {Icon && <Icon className={cn("size-4 shrink-0", bad ? "text-caution" : "text-flow")} aria-hidden />}
        {says}
      </p>
    </li>
  );
}

// Opened from the card, or from under the numbers before there is one.
export function SetGoals({ trigger, asked = false }: { trigger?: string; asked?: boolean }) {
  const { ws } = useWorkspace();
  const [own, setOwn] = useState(false);
  const [byLink, setByLink] = useAsked(asked ? "goals" : "");
  const open = own || byLink;
  const close = (o: boolean) => (setOwn(o), setByLink(o));
  if (!can(ws, "edit")) return null;
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1.5 rounded-sm outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 print:hidden"
        >
          {trigger ? (
            <span className="underline underline-offset-4">{trigger}</span>
          ) : (
            <>
              <Target className="size-3.5" /> Set a goal
            </>
          )}
        </button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Goals for each month</DialogTitle>
          <DialogDescription>
            Fill in the ones you work towards, and leave the rest empty. They start again on the 1st.
          </DialogDescription>
        </DialogHeader>
        {open && <Form done={() => close(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function Form({ done }: { done: () => void }) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const now = useGoals().data;
  const last = useQuery({
    queryKey: ["goals-last", path],
    staleTime: 60_000,
    queryFn: () =>
      get<{ values: Partial<Record<Measure, number | null>>; currency: string | null }>(
        `${path}/goals/last?tz=${encodeURIComponent(tz)}`,
      ),
  }).data;
  if (!now || !last) return <Skeleton className="h-56 rounded-lg" />;
  const mine = MEASURES.filter((m) => ws.kind === "both" || sideOf(m) === ws.kind);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const goals = Object.fromEntries(mine.map((m) => [m, Number(f.get(m)) || null]));
    setBusy(true);
    try {
      await call("PUT", `${path}/goals`, { tz, goals });
      await qc.invalidateQueries({ queryKey: ["goals", path] });
      toast.success("Goals saved");
      done();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  const was = (m: Measure) => {
    const v = last.values[m];
    return v == null || !v
      ? undefined
      : `${isMoney(m) ? money(v, last.currency) : Math.round(v).toLocaleString("en")} last month`;
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-4">
      {mine.map((m) => (
        <TextField
          key={m}
          label={`${ASK[m]}${isMoney(m) && last.currency ? `, in ${last.currency}` : ""}`}
          name={m}
          type="number"
          min={0}
          step={isMoney(m) ? "any" : 1}
          defaultValue={now
            .find((g) => g.measure === m)
            ?.amount.toFixed(isMoney(m) ? 2 : 0)
            .replace(/\.00$/, "")}
          {...(was(m) && { hint: was(m)! })}
        />
      ))}
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          Save goals
        </Button>
      </DialogFooter>
    </form>
  );
}
