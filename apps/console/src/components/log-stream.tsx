import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Confirm } from "@/components/confirm";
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
import { call, get } from "@/lib/api";
import { ago, plural } from "@/lib/format";
import { showError } from "@/lib/workspace";

type Stream = {
  url: string;
  header: string | null;
  lastSentAt: string | null;
  lastError: string | null;
  waiting: number;
};

// B314: for a company that keeps its logs in one place already.
export function LogStream() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["log-stream"],
    queryFn: () => get<{ stream: Stream | null }>("/security-log/stream").then((r) => r.stream),
    refetchInterval: 15_000,
  });
  const again = () => qc.invalidateQueries({ queryKey: ["log-stream"] });
  if (q.data === undefined) return null;
  const s = q.data;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-xl border bg-card px-5 py-4">
      <div className="min-w-0">
        <p className="font-semibold">
          {s ? `Sent to ${new URL(s.url).host} as it happens` : "Send it to your own tools as it happens"}
        </p>
        <p className="mt-1 max-w-[62ch] text-sm text-muted-foreground">
          {!s ? (
            "Such as Splunk, Datadog or Microsoft Sentinel. Changes inside every workspace go along."
          ) : s.lastError ? (
            <span className="text-fault">
              Stopped getting there, as {s.lastError}. {plural(s.waiting, "entry", "entries")}{" "}
              {s.waiting === 1 ? "waits" : "wait"}, and it is tried again by itself.
            </span>
          ) : s.lastSentAt ? (
            `The last went ${ago(s.lastSentAt)}. Changes inside every workspace go along.`
          ) : (
            "It took the test. The next thing that happens goes there."
          )}
        </p>
      </div>
      <div className="flex gap-2">
        <Where s={s} onDone={again} />
        {s && (
          <Confirm
            title="Stop sending the log?"
            description="It is still kept here, and you can download it."
            action="Stop"
            onConfirm={() => void call("DELETE", "/security-log/stream").then(again, showError)}
          >
            <Button variant="ghost">Stop</Button>
          </Confirm>
        )}
      </div>
    </div>
  );
}

function Where({ s, onDone }: { s: Stream | null; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState("");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim() || null;
    setBusy(true);
    setWrong("");
    try {
      await call("PUT", "/security-log/stream", {
        url: text("url"),
        header: text("value") ? text("header") : null,
        value: text("value"),
      });
      toast.success("It took a test entry");
      setOpen(false);
      onDone();
    } catch (err) {
      setWrong((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => (setOpen(o), setWrong(""))}>
      <DialogTrigger asChild>
        <Button variant="outline">{s ? "Change" : "Set it up"}</Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Where to send the log</DialogTitle>
            <DialogDescription>
              Each entry as JSON, a few seconds after it happens. A test entry goes first, and this is kept only if it
              gets there.
            </DialogDescription>
          </DialogHeader>
          <TextField
            label="Address"
            name="url"
            type="url"
            defaultValue={s?.url}
            placeholder="https://http-inputs-acme.splunkcloud.com/services/collector/raw"
            required
            autoFocus
          />
          <TextField
            label="Header for its key"
            name="header"
            defaultValue={s?.header ?? "Authorization"}
            hint="Datadog calls it DD-API-KEY."
          />
          <TextField
            label="The key"
            name="value"
            type="password"
            autoComplete="off"
            placeholder={s?.header ? "Paste it again" : "Splunk 1234-..."}
            hint="As the header holds it, so with Splunk in front for Splunk. Empty if it needs none."
          />
          {wrong && (
            <p role="alert" className="text-sm text-destructive">
              {wrong}
            </p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {busy ? "Trying it" : "Try it and save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
