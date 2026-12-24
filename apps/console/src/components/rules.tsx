import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { call, get, type Rules } from "@/lib/api";
import { plural } from "@/lib/format";
import { Failed, showError } from "@/lib/workspace";
import { lost } from "@/lib/missing";

type Answer = {
  rules: Rules;
  everywhere?: Rules;
  behind: { id: string; name: string; tools: string[]; approvers: number }[];
};
const APPROVALS: Record<Rules["approvals"], string> = {
  off: "Up to each workspace",
  protected: "For ad platforms, conversion events and consent",
  all: "For every change",
};
const ORDER = ["off", "protected", "all"] as const;
export const atLeast = (least: Rules["approvals"]) => (a: Rules["approvals"]) =>
  ORDER.indexOf(a) >= ORDER.indexOf(least);
const list = (xs: string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(xs);

// B312: at is /rules for every workspace, or a group's own.
export function RulesCard({ at }: { at: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["rules", at], queryFn: () => get<Answer>(at) });
  if (lost(q)) return <Failed error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-44 rounded-xl" />;
  const { rules, everywhere, behind } = q.data;
  const set = async (change: Partial<Rules>) => {
    try {
      await call("PUT", at, { ...rules, ...change });
      toast.success("Saved");
    } catch (err) {
      showError(err);
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["rules"] }),
      qc.invalidateQueries({ queryKey: ["workspaces"] }),
      qc.invalidateQueries({ queryKey: ["draft"] }),
    ]);
  };
  // What is already asked of everyone is shown, and can't be asked for less here.
  const least = everywhere?.approvals ?? "off";
  const approvals = atLeast(least)(rules.approvals) ? rules.approvals : least;
  const consent = rules.consent || !!everywhere?.consent;
  const open = consent ? behind.filter((w) => w.tools.length) : [];
  const alone = approvals === "off" ? [] : behind.filter((w) => !w.approvers);
  return (
    <div className="divide-y rounded-xl border bg-card">
      <div className="grid gap-x-8 gap-y-3 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_24rem] sm:items-center">
        <div>
          <Label htmlFor="rule-approvals" className="text-base font-semibold">
            A second person approves before publishing
          </Label>
          <p className="mt-1 text-sm text-muted-foreground">
            {least !== "off"
              ? "Asked of every workspace. It can only be stricter here."
              : "A workspace can ask for more, and never for less."}
          </p>
          {alone.length > 0 && (
            <p className="mt-2 text-sm text-caution">
              Nobody can approve at {list(alone.map((w) => w.name))} yet. Tick Approver for someone there.
            </p>
          )}
        </div>
        <Select value={approvals} onValueChange={(v) => void set({ approvals: v as Rules["approvals"] })}>
          <SelectTrigger id="rule-approvals" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ORDER.filter(atLeast(least)).map((k) => (
              <SelectItem key={k} value={k}>
                {APPROVALS[k]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex items-start justify-between gap-6 px-5 py-4">
        <div>
          <Label htmlFor="rule-consent" className="text-base font-semibold">
            Every tool waits for the visitor&apos;s yes
          </Label>
          <p className="mt-1 text-sm text-muted-foreground">
            Nothing can be published that sends to a tool whatever the visitor said. A warehouse of your own is left
            out.
          </p>
          {open.length > 0 && (
            <div className="mt-2 text-sm text-caution">
              {plural(open.length, "workspace")} still {open.length === 1 ? "sends" : "send"} without asking, from
              before: {list(open.map((w) => `${w.name} to ${list(w.tools)}`))}.
            </div>
          )}
        </div>
        <Switch
          id="rule-consent"
          checked={consent}
          disabled={!!everywhere?.consent}
          onCheckedChange={(on) => void set({ consent: on })}
        />
      </div>
    </div>
  );
}
