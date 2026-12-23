import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { EventPicker, useEventNames } from "@/components/event-picker";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { type AlertRule, type Source, call, get } from "@/lib/api";
import { useAsked } from "@/lib/asked";
import { count, plural } from "@/lib/format";
import { useGoals } from "@/lib/insights";
import { showError, useDraft, useWorkspace } from "@/lib/workspace";
import { Span, useAlerts, watches } from "@/pages/health/watch";

// An alert as a sentence with its blanks filled in, so what it says is what it does.
export function AlertForm() {
  const { path, me, ws } = useWorkspace();
  const qc = useQueryClient();
  const draft = useDraft();
  const [open, setOpen] = useAsked("alert");
  const [kind, setKind] = useState<AlertRule["kind"]>("drop");
  const [fall, setFall] = useState("30");
  const [cost, setCost] = useState("");
  const goals = useGoals().data;
  const currency = useAlerts().data?.currency ?? null;
  const all = useQuery({
    queryKey: ["sources", path],
    queryFn: () => get<{ sources: Source[] }>(`${path}/sources`).then((r) => r.sources),
  });
  const known = useEventNames();
  const [destination, setDestination] = useState("*");
  const [picked, setSource] = useState<string>();
  const [event, setEvent] = useState(ws.kind === "leads" ? "Lead Created" : "Order Completed");
  const [direction, setDirection] = useState<"above" | "below">("below");
  const [times, setTimes] = useState("1");
  const [span, setSpan] = useState("1d");
  const [busy, setBusy] = useState(false);
  const sources = (all.data ?? []).filter((s) => s.module !== "csv");
  const source = picked ?? sources.find((s) => s.type === "browser")?.name ?? sources[0]?.name;
  const month = known.data?.find((e) => e.name === event)?.count ?? 0;
  const destinations = Object.keys(draft.data?.config.destinations ?? {});

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim();
    const threshold =
      kind === "volume"
        ? Math.max(0, Math.round(Number(times)))
        : kind === "drop"
          ? Number(fall)
          : kind === "waste"
            ? Math.max(1, Math.round(Number(cost)))
            : 0;
    const rule = {
      kind,
      destination: kind === "dead" ? destination : null,
      source: kind === "silence" ? (source ?? null) : null,
      event: kind === "volume" ? event : null,
      window: kind === "dead" ? "1h" : span,
      threshold,
      direction: kind === "volume" ? direction : ("above" as const),
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    setBusy(true);
    try {
      await call("POST", `${path}/alert-rules`, {
        name: watches({ ...rule, currency }, ws.kind).slice(0, 100),
        ...Object.fromEntries(Object.entries(rule).filter(([, v]) => v !== null)),
        emails: text("emails")
          .split(/[\s,]+/)
          .filter(Boolean),
        ...(text("slack") ? { slackWebhook: text("slack") } : {}),
      });
      await qc.invalidateQueries({ queryKey: ["alerts", path] });
      setOpen(false);
      toast.success("You'll hear about it");
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  const row =
    "flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3.5 transition-colors duration-150 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-card";
  const blanks = "mt-3 flex animate-in flex-wrap items-center gap-2 duration-150 fade-in";
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Bell /> Add an alert
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="text-xl" id="tell-me">
            Tell me when
          </DialogTitle>
          <DialogDescription className="sr-only">Choose what to be told about, and where.</DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void submit(e)} className="grid gap-6">
          <RadioGroup
            value={kind}
            onValueChange={(v) => setKind(v as typeof kind)}
            aria-labelledby="tell-me"
            className="gap-2.5"
          >
            <div className={row}>
              <RadioGroupItem value="drop" id="when-drop" className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <Label htmlFor="when-drop" className="cursor-pointer text-base">
                  My numbers fall
                </Label>
                {kind === "drop" && (
                  <>
                    <div className={blanks}>
                      {{ shop: "Orders", leads: "Leads", both: "Orders, leads" }[ws.kind]} or visitors fall
                      <Select value={fall} onValueChange={setFall}>
                        <SelectTrigger aria-label="How far" className="bg-card">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {["20", "30", "50"].map((p) => (
                            <SelectItem key={p} value={p}>
                              {p}%
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      or more below usual
                    </div>
                    <p className="mt-2.5 text-sm text-muted-foreground">
                      Compares the last 3 days with the same days of the 4 weeks before. A fall that happens by chance
                      is left out.
                    </p>
                  </>
                )}
              </div>
            </div>
            <div className={row}>
              <RadioGroupItem value="waste" id="when-waste" className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <Label htmlFor="when-waste" className="cursor-pointer text-base">
                  An ad costs money and brings nothing
                </Label>
                {kind === "waste" && (
                  <div className={blanks}>
                    A campaign costs {currency ?? ""}
                    <Input
                      aria-label="How much"
                      type="number"
                      min={1}
                      step={1}
                      required
                      value={cost}
                      onChange={(e) => setCost(e.target.value)}
                      placeholder="200"
                      className="w-28 bg-card"
                    />
                    or more in a week, with no {{ shop: "orders", leads: "leads", both: "orders or leads" }[ws.kind]}
                  </div>
                )}
              </div>
            </div>
            <div className={row}>
              <RadioGroupItem value="goal" id="when-goal" className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <Label htmlFor="when-goal" className="cursor-pointer text-base">
                  A goal won&apos;t be reached
                </Label>
                {kind === "goal" && (
                  <p className="mt-2.5 text-sm text-muted-foreground">
                    {goals?.length === 0 ? (
                      <>
                        You have none yet.{" "}
                        <Link to="../performance?do=goals" relative="path" className="underline underline-offset-4">
                          Set a goal
                        </Link>{" "}
                        first.
                      </>
                    ) : (
                      "When this month is heading more than 10% short of one, or ads cost more than you wanted to pay."
                    )}
                  </p>
                )}
              </div>
            </div>
            <div className={row}>
              <RadioGroupItem value="dead" id="when-dead" className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <Label htmlFor="when-dead" className="cursor-pointer text-base">
                  An event doesn&apos;t reach a tool
                </Label>
                {kind === "dead" && (
                  <div className={blanks}>
                    An event doesn&apos;t reach
                    <Select value={destination} onValueChange={setDestination}>
                      <SelectTrigger aria-label="Which tool" className="bg-card">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="*">any tool</SelectItem>
                        {destinations.map((d) => (
                          <SelectItem key={d} value={d}>
                            {d}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
            </div>
            <div className={row}>
              <RadioGroupItem value="volume" id="when-volume" className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <Label htmlFor="when-volume" className="cursor-pointer text-base">
                  {ws.kind === "leads" ? "Leads" : "Orders"}, or anything else, slow down or jump
                </Label>
                {kind === "volume" && (
                  <>
                    <div className={blanks}>
                      <EventPicker label="Event" value={event} onChange={setEvent} />
                      happens
                      <Select value={direction} onValueChange={(v) => setDirection(v as typeof direction)}>
                        <SelectTrigger aria-label="Fewer or more" className="bg-card">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="below">fewer than</SelectItem>
                          <SelectItem value="above">more than</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input
                        aria-label="How many times"
                        type="number"
                        min={direction === "below" ? 1 : 0}
                        required
                        value={times}
                        onChange={(e) => setTimes(e.target.value)}
                        className="w-20 bg-card"
                      />
                      times in <Span value={span} onChange={setSpan} />
                    </div>
                    {month > 0 && (
                      <p className="mt-2.5 text-sm text-muted-foreground">
                        {month >= 30
                          ? `It happens about ${count(Math.round(month / 30))} times a day now.`
                          : `It happened ${plural(month, "time")} in the last 30 days.`}
                      </p>
                    )}
                  </>
                )}
              </div>
            </div>
            <div className={row}>
              <RadioGroupItem value="silence" id="when-silence" className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <Label htmlFor="when-silence" className="cursor-pointer text-base">
                  My site or an app goes quiet
                </Label>
                {kind === "silence" && (
                  <div className={blanks}>
                    Nothing comes from
                    <Select value={source ?? ""} onValueChange={setSource}>
                      <SelectTrigger aria-label="Source" className="bg-card">
                        <SelectValue placeholder="Choose a source" />
                      </SelectTrigger>
                      <SelectContent>
                        {sources.map((s) => (
                          <SelectItem key={s.id} value={s.name}>
                            {s.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    for <Span value={span} onChange={setSpan} />
                  </div>
                )}
              </div>
            </div>
          </RadioGroup>
          {me.mail ? (
            <TextField
              label="Email"
              name="emails"
              defaultValue={me.email}
              placeholder="you@shop.example, team@shop.example"
            />
          ) : (
            <TextField
              label="Email"
              name="emails"
              disabled
              hint="Email is off on this server. An admin turns it on. Slack and Discord still work."
            />
          )}
          <TextField
            label="Slack or Discord"
            name="slack"
            type="url"
            placeholder="Paste a channel's webhook link"
            hint="Kept secret. Only its last four characters are shown again."
          />
          <DialogFooter>
            <Button type="submit" disabled={busy || (kind === "silence" && !source) || (kind === "waste" && !currency)}>
              Add the alert
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
