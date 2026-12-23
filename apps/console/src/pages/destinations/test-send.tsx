import { useQueryClient } from "@tanstack/react-query";
import { Check, Minus, Send, X } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Json, Reveal } from "@/components/reveal";
import { TestEvents } from "@/components/test-events";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { type Module, call } from "@/lib/api";
import { cn } from "@/lib/utils";
import { showError, useWorkspace } from "@/lib/workspace";

type TestResult = {
  ok: boolean;
  results: {
    from: string;
    event: string;
    eventId: string;
    payload: unknown;
    ok: boolean;
    response?: unknown;
    error?: { message: string };
  }[];
  skipped: { from: string; event: string; reason: string }[];
};

// B127: recent or chosen events through the vendor's test facility, as the draft has them.
export function VendorTest({ name, module }: { name: string; module: Module }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TestResult>();
  const [picked, setPicked] = useState<string[]>([]);
  if (!module.testMode)
    return (
      <section className="px-5 py-4">
        <h2 className="font-semibold">Test</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {module.title} has no test mode. Watch its deliveries on Health.
        </p>
      </section>
    );
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const code = String(f.get("code") ?? "").trim();
    setBusy(true);
    try {
      const r = await call<TestResult>("POST", `${path}/destinations/${name}/test`, {
        ...(picked.length && { eventIds: picked }),
        ...(code && { code }),
      });
      setResult(r);
      await qc.invalidateQueries({ queryKey: ["checklist", path] });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  // A webhook has no vendor test mode, so the test goes to its own URL, flagged. So does a tool
  // someone made, which has a name.
  const own = module.name === "webhook";
  const who = own ? "your URL" : module.title;
  const Who = who.replace(/^./, (c) => c.toUpperCase());
  const taken = result?.results.filter((r) => r.ok).length ?? 0;
  // One reason for every refusal (often the credentials) reads once, at the top.
  const reasons = new Set(result?.results.filter((r) => !r.ok).map((r) => r.error?.message));
  const shared = !taken && reasons.size === 1 ? [...reasons][0] : undefined;
  return (
    <section className="px-5 py-4">
      <h2 className="font-semibold">Test</h2>
      <p className="mt-0.5 mb-3 text-sm text-muted-foreground">
        {module.testMode === "marked" && !own ? (
          <>
            Send your latest events to {module.title} and see its answer. It has no test mode, so it takes them as real
            ones. Each carries the header <code className="font-mono text-[13px]">X-Olanva-Test</code>.
          </>
        ) : own ? (
          <>
            Send your latest events to your URL, marked with{" "}
            <code className="font-mono text-[13px]">&quot;test&quot;: true</code>. Whatever listens there runs on them,
            so use this while you set it up.
          </>
        ) : (
          <>Send your latest events to {module.title}&apos;s test mode and see its answer. Nothing goes live.</>
        )}
      </p>
      <form onSubmit={submit} className="grid gap-3">
        {module.testMode === "test_event_code" && (
          <div className="grid gap-1.5">
            <Label htmlFor="test-code">Test code</Label>
            <Input id="test-code" name="code" required placeholder="TEST12345" />
            <p className="text-xs text-muted-foreground">From the Test events screen in {module.title}.</p>
          </div>
        )}
        <Reveal label="Choose which events">
          <TestEvents picked={picked} onChange={setPicked} />
        </Reveal>
        <Button type="submit" variant="outline" disabled={busy}>
          {busy ? <Spinner /> : <Send />}
          {busy
            ? `Sending to ${who}`
            : picked.length
              ? `Send ${picked.length === 1 ? "it" : `these ${picked.length}`} as a test`
              : "Send test"}
        </Button>
      </form>
      {result && !busy && (
        <div className="mt-4 animate-in fade-in slide-in-from-top-1 duration-200">
          <p className={cn("text-sm font-medium", result.ok ? "text-flow" : "text-fault")}>
            {result.ok
              ? `${Who} took ${taken === 1 ? "the test event" : `all ${taken} test events`}`
              : `${Who} refused ${result.results.length - taken} of ${result.results.length}`}
            {shared && `: ${shared}`}
          </p>
          <ul aria-label="Test results" className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-2.5 text-sm">
            {result.results.map((r, i) => (
              <li key={r.eventId} className="flex min-w-0 gap-2.5">
                <span
                  className={cn(
                    "mt-0.5 grid size-5 shrink-0 animate-pop place-items-center rounded-full",
                    r.ok ? "bg-flow text-flow-foreground" : "bg-fault text-fault-foreground",
                  )}
                  style={{ animationDelay: `${i * 60}ms`, animationFillMode: "both" }}
                >
                  {r.ok ? <Check className="size-3" strokeWidth={3} /> : <X className="size-3" strokeWidth={3} />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{r.event}</p>
                  <p className="text-muted-foreground">
                    {r.ok ? "Taken" : shared ? "Refused" : `Refused: ${r.error?.message}`}
                  </p>
                  <Reveal label="What was sent and the answer" className="mt-0.5">
                    <Json value={{ sent: r.payload, answer: r.ok ? r.response : r.error }} />
                  </Reveal>
                </div>
              </li>
            ))}
            {result.skipped.map((s) => (
              <li key={s.from} className="flex gap-2.5 text-muted-foreground">
                <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border">
                  <Minus className="size-3" />
                </span>
                <p className="min-w-0">
                  <span className="font-medium text-foreground">{s.event}</span> not sent.{" "}
                  {s.reason.replace(/^./, (c) => c.toUpperCase())}
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
