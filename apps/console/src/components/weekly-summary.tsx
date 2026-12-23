import { useState, type FormEvent } from "react";
import { CalendarClock, Check, Send } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Reveal } from "@/components/reveal";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { call, get } from "@/lib/api";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAsked } from "@/lib/asked";
import { can, Failed, showError, useWorkspace } from "@/lib/workspace";

type Saved = {
  emails: string[];
  webhookHint: string | null;
  chat: "slack" | "discord" | null;
  day: number;
  hour: number;
  tz: string;
  nextAt: string;
  asked: boolean;
  lastSentAt: string | null;
  lastResult: Record<string, string> | null;
};
type Section = {
  side: string;
  title: string | null;
  headline: string | null;
  figures: { label: string; value: string; moved: string | null }[];
  notes: string[];
  days: { day: string; value: number }[];
};
type Answer = { summary: Saved | null; preview: { workspace: string; period: string; sections: Section[] } };

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const CHAT = { slack: "Slack", discord: "Discord" };
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const place = (zone: string) => zone.split("/").at(-1)!.replace(/_/g, " ");
const hour = (h: number) =>
  new Intl.DateTimeFormat("en", { hour: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 0, 1, h)));
const chatOf = (url: string): keyof typeof CHAT | undefined =>
  /^https:\/\/(\w+\.)?discord(app)?\.com\/api\/webhooks\//.test(url)
    ? "discord"
    : url.startsWith("https://hooks.slack.com/")
      ? "slack"
      : undefined;

// Asked for, or taken by the worker and not answered yet.
const onItsWay = (s: Saved | null | undefined) =>
  !!s && (s.asked || (s.lastResult !== null && !Object.keys(s.lastResult).length));

export function useSummary() {
  const { path, ws } = useWorkspace();
  // Only shown to someone who may change it.
  return useQuery({
    queryKey: ["summary", path],
    enabled: can(ws, "edit"),
    queryFn: () => get<Answer>(`${path}/summary?tz=${encodeURIComponent(tz)}`),
    refetchInterval: (q) => (onItsWay(q.state.data?.summary) ? 1500 : false),
  });
}

// B254: last week in a message, seen before it is set up, sent on a day they pick.
export function WeeklySummary() {
  const { ws } = useWorkspace();
  const q = useSummary();
  const on = q.data?.summary;
  const [open, setOpen] = useAsked("weekly");
  if (!can(ws, "edit")) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <CalendarClock /> {on ? `Sent ${DAYS[on.day - 1]}s` : "Get this weekly"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] gap-0 overflow-y-auto p-0 sm:max-w-4xl">
        <div className="grid md:grid-cols-2">
          <div className="grid content-start gap-5 p-6">
            <DialogHeader>
              <DialogTitle>Weekly summary</DialogTitle>
              <DialogDescription>Last week&apos;s numbers, sent to where you already are.</DialogDescription>
            </DialogHeader>
            {q.error ? (
              <Failed error={q.error} retry={() => q.refetch()} />
            ) : q.data ? (
              <Setup key={String(!!on)} saved={on ?? null} />
            ) : (
              <Skeleton className="h-72" />
            )}
          </div>
          <div className="border-t bg-secondary/60 p-6 md:border-t-0 md:border-l">
            <p className="mb-3 text-sm text-muted-foreground">What you&apos;d get for last week</p>
            {q.data ? <Preview p={q.data.preview} /> : <Skeleton className="h-80" />}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Setup({ saved }: { saved: Saved | null }) {
  const { path, me } = useWorkspace();
  const qc = useQueryClient();
  const [day, setDay] = useState(String(saved?.day ?? 1));
  const [at, setAt] = useState(String(saved?.hour ?? 9));
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["summary", path] });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const emails = String(new FormData(e.currentTarget).get("emails") ?? "")
      .split(/[\s,;]+/)
      .filter(Boolean);
    void act(async () => {
      await call("PUT", `${path}/summary`, {
        emails,
        ...(url.trim() && { webhook: url.trim() }),
        day: Number(day),
        hour: Number(at),
        tz,
      });
      setUrl("");
      toast.success(`Every ${DAYS[Number(day) - 1]} at ${hour(Number(at))}`);
    });
  };
  const to = chatOf(url.trim());
  const sending = onItsWay(saved);
  return (
    <form onSubmit={submit} className="grid gap-5">
      <div className="grid gap-2">
        <Label htmlFor="sum-day">When</Label>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={day} onValueChange={setDay}>
            <SelectTrigger id="sum-day" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DAYS.map((d, i) => (
                <SelectItem key={d} value={String(i + 1)}>
                  {d}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-sm">at</span>
          <Select value={at} onValueChange={setAt}>
            <SelectTrigger aria-label="Hour" className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Array.from({ length: 24 }, (_, h) => (
                <SelectItem key={h} value={String(h)}>
                  {hour(h)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-sm text-muted-foreground">in {place(tz)}</span>
        </div>
      </div>
      <div className="grid gap-2">
        <Label htmlFor="sum-chat">Slack or Discord channel</Label>
        <Input
          id="sum-chat"
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={
            saved?.webhookHint
              ? `${CHAT[saved.chat ?? "slack"]}, ends in ${saved.webhookHint}. Paste to replace`
              : "Paste its webhook link"
          }
        />
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {url.trim()
            ? to
              ? `This one is ${CHAT[to]}.`
              : "Not a link from Slack or Discord. It's sent in Slack's form."
            : "Stored sealed. Only its last four characters are shown again."}
        </p>
        <Reveal label="Where to find the link">
          <ul className="mt-2 grid gap-2 text-sm text-muted-foreground">
            <li>
              <span className="font-medium text-foreground">Discord.</span> Open the channel&apos;s settings, then
              Integrations, Webhooks, New webhook, Copy webhook URL.
            </li>
            <li>
              <span className="font-medium text-foreground">Slack.</span> Add the Incoming Webhooks app to a channel,
              then copy the webhook URL.
            </li>
          </ul>
        </Reveal>
      </div>
      <TextField
        label="Emails"
        name="emails"
        defaultValue={saved ? saved.emails.join(", ") : me.mail ? me.email : ""}
        disabled={!me.mail}
        placeholder="you@company.com"
        hint={
          me.mail
            ? "Separate several with a comma."
            : "Email is off on this server. An admin turns it on. Slack and Discord still work."
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={busy}>
          {saved ? "Save" : "Turn it on"}
        </Button>
        {saved && (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={busy || sending}
              onClick={() => void act(() => call("POST", `${path}/summary/send`))}
            >
              {sending ? <Spinner /> : <Send />} Send one now
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => void act(() => call("DELETE", `${path}/summary`))}
            >
              Turn off
            </Button>
          </>
        )}
      </div>
      {saved && !sending && saved.lastResult && (
        <Went result={saved.lastResult} chat={saved.chat} at={saved.lastSentAt} />
      )}
    </form>
  );
}

// How the last one went, each way it was sent.
function Went({ result, chat, at }: { result: Record<string, string>; chat: Saved["chat"]; at: string | null }) {
  return (
    <ul role="status" className="grid gap-1.5 text-sm">
      {Object.entries(result).map(([k, v]) => {
        const ok = v === "sent";
        const way = k === "chat" ? CHAT[chat ?? "slack"] : "email";
        return (
          <li key={k} className={cn("flex items-start gap-2", !ok && k !== "note" && "text-fault")}>
            {ok && (
              <span className="mt-0.5 grid size-4 shrink-0 animate-pop place-items-center rounded-full bg-flow text-flow-foreground">
                <Check className="size-2.5" strokeWidth={3.5} aria-hidden />
              </span>
            )}
            {ok ? `Sent to ${way} ${ago(at)}` : `${v.charAt(0).toUpperCase()}${v.slice(1)}.`}
          </li>
        );
      })}
    </ul>
  );
}

function Preview({ p }: { p: Answer["preview"] }) {
  if (!p.sections.length)
    return (
      <p className="rounded-lg border bg-card px-4 py-6 text-sm text-muted-foreground">
        Nothing happened last week, so nothing would be sent.
      </p>
    );
  return (
    <div className="grid gap-4">
      <p className="font-semibold">
        {p.workspace} <span className="font-normal text-muted-foreground">{p.period}</span>
      </p>
      {p.sections.map((s) => {
        const top = Math.max(1, ...s.days.map((d) => d.value));
        return (
          <article key={s.side} className="grid gap-4 rounded-lg border bg-card p-4">
            <div>
              {s.title && <h3 className="font-semibold">{s.title}</h3>}
              {s.headline && <p className="mt-0.5 text-sm">{s.headline}</p>}
            </div>
            <dl className="grid grid-cols-3 gap-3">
              {s.figures.map((f) => (
                <div key={f.label} className="min-w-0">
                  <dt className="text-xs text-muted-foreground">{f.label}</dt>
                  <dd className="truncate text-xl leading-tight font-semibold">{f.value}</dd>
                  <dd className="text-xs text-muted-foreground">{f.moved}</dd>
                </div>
              ))}
            </dl>
            <div aria-hidden className="flex h-12 items-end gap-1.5">
              {s.days.map((d) => (
                <span
                  key={d.day}
                  className={cn("flex-1 rounded-t-xs", d.value ? "bg-flow" : "bg-border")}
                  style={{ height: d.value ? `${Math.max(6, (d.value / top) * 100)}%` : "2px" }}
                />
              ))}
            </div>
            {s.notes.length > 0 && (
              <ul className="grid gap-1 text-sm">
                {s.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            )}
          </article>
        );
      })}
    </div>
  );
}
