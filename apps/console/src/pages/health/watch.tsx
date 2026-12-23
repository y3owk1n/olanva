import { useQuery } from "@tanstack/react-query";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { type Alert as AlertRow, type AlertRule, type Workspace, get } from "@/lib/api";
import { count, sourceName } from "@/lib/format";
import { money } from "@/lib/insights";
import { useWorkspace } from "@/lib/workspace";

// currency is what the workspace reports in, for an amount.
export function useAlerts() {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["alerts", path],
    queryFn: () => get<{ rules: AlertRule[]; alerts: AlertRow[]; currency: string | null }>(`${path}/alerts`),
  });
}

const SPANS: [window: string, words: string][] = [
  ["1h", "an hour"],
  ["6h", "6 hours"],
  ["1d", "a day"],
  ["7d", "a week"],
];

// 24h and 1d are one span, and one set over the API can be any.
const spanWords = (w: string) => SPANS.find(([k]) => k === (w === "24h" ? "1d" : w))?.[1] ?? w;

export function watches(
  r: Pick<AlertRule, "kind" | "destination" | "source" | "event" | "direction" | "threshold" | "window" | "currency">,
  kind: Workspace["kind"],
): string {
  if (r.kind === "drop")
    return `Orders, leads or visitors fall ${r.threshold}% or more below usual`.replace(
      /^Orders, leads/,
      kind === "both" ? "Orders, leads" : kind === "leads" ? "Leads" : "Orders",
    );
  if (r.kind === "waste") return `An ad costs ${money(r.threshold, r.currency)} in a week and brings nothing`;
  if (r.kind === "goal") return "A goal won't be reached this month";
  if (r.kind === "silence") return `Nothing comes from ${sourceName(r.source ?? "")} for ${spanWords(r.window)}`;
  const tool = r.destination === "*" ? "any tool" : r.destination;
  if (r.kind === "dead")
    return r.threshold
      ? `More than ${count(r.threshold)} events don't reach ${tool} in ${spanWords(r.window)}`
      : `An event doesn't reach ${tool}`;
  if (r.direction === "below" && r.threshold === 1) return `${r.event} doesn't happen for ${spanWords(r.window)}`;
  return `${r.event} happens ${r.direction === "below" ? "fewer" : "more"} than ${r.threshold === 1 ? "once" : `${count(r.threshold)} times`} in ${spanWords(r.window)}`;
}

export function Span({ value, onChange }: { value: string; onChange: (w: string) => void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label="How long" className="w-28 bg-card">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {SPANS.map(([k, words]) => (
          <SelectItem key={k} value={k}>
            {words}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
