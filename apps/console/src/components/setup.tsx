import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Upload } from "lucide-react";
import { toast } from "sonner";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { call, get, type Setup, type SetupLeft, type SetupPart } from "@/lib/api";
import { itemLabel, plural } from "@/lib/format";
import { can, useWorkspace } from "@/lib/workspace";
import { SAYS_IT } from "@/lib/missing";

// B292: one client's setup, to start another from.

const PARTS: { part: SetupPart; title: string; says?: string; of: (s: Setup) => number; one: string }[] = [
  { part: "tracking", title: "What you track", of: (s) => Object.keys(s.config.plan).length, one: "event" },
  {
    part: "tools",
    title: "Tools, and the events each gets",
    says: "Each asks for its own account and key.",
    of: (s) => Object.keys(s.config.destinations).length,
    one: "tool",
  },
  { part: "audiences", title: "Audiences", of: (s) => Object.keys(s.config.audiences ?? {}).length, one: "audience" },
  {
    part: "consent",
    title: "Consent",
    says: "What visitors are asked, and how your banner answers.",
    of: (s) => (s.config.consent ? 1 : 0),
    one: "setting",
  },
  {
    part: "page",
    title: "Events caught on the site",
    says: "Only fits a site built the same way.",
    of: (s) => Object.keys(s.config.rules ?? {}).length,
    one: "event",
  },
  { part: "alerts", title: "Alerts", says: "You choose who hears of them.", of: (s) => s.alerts.length, one: "alert" },
];
const inIt = (s: Setup) => PARTS.filter((p) => p.of(s) > 0);
// Everything but what rarely fits another site.
export const usualParts = (s: Setup): SetupPart[] =>
  inIt(s)
    .map((p) => p.part)
    .filter((p) => p !== "page");

export function SetupParts({
  setup,
  value,
  onChange,
}: {
  setup: Setup;
  value: SetupPart[];
  onChange: (v: SetupPart[]) => void;
}) {
  const parts = inIt(setup);
  if (!parts.length)
    return (
      <p className="rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
        Nothing is live there yet, so there is nothing to take.
      </p>
    );
  return (
    <ul aria-label="What to take" className="divide-y rounded-lg border bg-card">
      {parts.map((p) => (
        <li key={p.part}>
          <Label htmlFor={`part-${p.part}`} className="flex cursor-pointer items-start gap-3 px-4 py-3 font-normal">
            <Checkbox
              id={`part-${p.part}`}
              className="mt-0.5"
              checked={value.includes(p.part)}
              onCheckedChange={(on) => onChange(on === true ? [...value, p.part] : value.filter((x) => x !== p.part))}
            />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{p.title}</span>
              {p.says && <span className="mt-0.5 block text-sm text-muted-foreground">{p.says}</span>}
            </span>
            {p.part !== "consent" && (
              <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{plural(p.of(setup), p.one)}</span>
            )}
          </Label>
        </li>
      ))}
    </ul>
  );
}

async function openSetup(file: File): Promise<Setup> {
  let raw: unknown;
  try {
    raw = JSON.parse(await file.text());
  } catch {
    raw = undefined;
  }
  if (!raw || typeof raw !== "object" || (raw as { olanva?: unknown }).olanva !== "setup")
    throw new Error("This isn't a setup file. It ends in .json and comes from Save this setup");
  const s = raw as Setup;
  return {
    ...s,
    alerts: s.alerts ?? [],
    config: {
      ...s.config,
      plan: s.config?.plan ?? {},
      destinations: s.config?.destinations ?? {},
      audiences: s.config?.audiences ?? {},
      rules: s.config?.rules ?? {},
    },
  };
}

const WHY: Record<SetupLeft["why"], (n: number) => string> = {
  here: (n) => `${plural(n, "thing")} you already had stayed as ${n === 1 ? "it was" : "they were"}`,
  tool: (n) => `${plural(n, "tool or alert")} left out, as the tool isn't here`,
  person: (n) => `${plural(n, "thing")} left out, as ${n === 1 ? "it names" : "they name"} someone`,
  fixed: (n) => `${plural(n, "tool")} came without values typed in for the other client`,
};
export function saidOf(left: SetupLeft[]): string | undefined {
  const said = (Object.keys(WHY) as SetupLeft["why"][]).flatMap((w) => {
    const n = left.filter((l) => l.why === w).length;
    return n ? [WHY[w](n)] : [];
  });
  return said.length ? `${said.join(". ")}.` : undefined;
}

export function PickSetup({ onPick, wrong }: { onPick: (s: Setup) => void; wrong: (why: string) => void }) {
  return (
    <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-dashed px-4 py-3 text-sm transition-colors duration-150 hover:border-foreground/30 has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50">
      <Upload className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="font-medium">Choose the setup file</span>
      <input
        type="file"
        accept=".json,application/json"
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) openSetup(f).then(onPick, (err: Error) => wrong(err.message));
        }}
      />
    </label>
  );
}

// In a workspace's settings: save its setup, or bring one in.
export function SetupSettings() {
  const { ws } = useWorkspace();
  return (
    <section aria-labelledby="setup" className="mt-6 max-w-xl rounded-xl border bg-card p-5">
      <h2 id="setup" className="font-semibold">
        Setup
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Start another client from this one. Keys, account ids and people stay here.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <SaveSetup />
        {can(ws, "edit") && <BringSetup />}
      </div>
    </section>
  );
}

function SaveSetup() {
  const { path } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [parts, setParts] = useState<SetupPart[]>();
  const [busy, setBusy] = useState(false);
  const q = useQuery({
    ...SAYS_IT,
    queryKey: ["setup", path],
    queryFn: () => get<{ setup: Setup; left: SetupLeft[] }>(`${path}/setup`),
    enabled: open,
    staleTime: 0,
  });
  const chosen = parts ?? (q.data ? usualParts(q.data.setup) : []);
  const left = q.data?.left.filter((l) => l.why === "person" || l.why === "fixed") ?? [];
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get("name")).trim();
    setBusy(true);
    try {
      const { setup } = await get<{ setup: Setup }>(`${path}/setup?parts=${chosen.join()}`);
      const url = URL.createObjectURL(
        new Blob([JSON.stringify({ ...setup, name }, null, 2)], { type: "application/json" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = `${
        name
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, "-")
          .replace(/^-+|-+$/g, "") || "olanva-setup"
      }.json`;
      a.click();
      URL.revokeObjectURL(url);
      setOpen(false);
      toast.success("Setup saved");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => (setOpen(o), setParts(undefined))}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Download /> Save this setup
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <form onSubmit={save} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Save this setup</DialogTitle>
            <DialogDescription>
              How things are set up here, as published. Keys, account ids and people are left out. The names you gave
              events and audiences stay, so read them before you share it.
            </DialogDescription>
          </DialogHeader>
          <TextField
            label="Name"
            name="name"
            placeholder="Clinic setup"
            hint="Say what it suits, not whose it is."
            required
            maxLength={100}
            autoFocus
          />
          {q.error ? (
            <p role="alert" className="text-sm text-destructive">
              {(q.error as Error).message}
            </p>
          ) : q.data ? (
            <SetupParts setup={q.data.setup} value={chosen} onChange={setParts} />
          ) : (
            <Spinner />
          )}
          {left.length > 0 && (
            <div className="text-sm text-muted-foreground">
              <p>Left out, as they may be this client&apos;s own:</p>
              <ul className="mt-1 list-disc pl-5">
                {left.map((l) => (
                  <li key={`${l.item}${l.why}`}>
                    {itemLabel(l.item)}
                    {l.why === "fixed" ? ": values typed into its fields" : ": names someone"}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <DialogFooter>
            <Button type="submit" disabled={busy || !chosen.length}>
              Save the file
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function BringSetup() {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [setup, setSetup] = useState<Setup>();
  const [parts, setParts] = useState<SetupPart[]>([]);
  const [wrong, setWrong] = useState("");
  const [busy, setBusy] = useState(false);
  const show = (o: boolean) => (setOpen(o), setSetup(undefined), setWrong(""));
  async function bring() {
    setBusy(true);
    setWrong("");
    try {
      const { left } = await call<{ left: SetupLeft[] }>("POST", `${path}/setup`, { setup, parts });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["draft", path] }),
        qc.invalidateQueries({ queryKey: ["alerts", path] }),
      ]);
      show(false);
      toast.success(`${setup!.name} is in your draft`, { description: saidOf(left) ?? "Look it over, then publish." });
    } catch (err) {
      setWrong((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={show}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Upload /> Bring one in
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{setup ? `Use ${setup.name}?` : "Bring in a setup"}</DialogTitle>
          <DialogDescription>
            {setup
              ? "It goes into your draft. What you already have stays as it is."
              : "From a file saved in another workspace, or one someone shared."}
          </DialogDescription>
        </DialogHeader>
        {setup ? (
          <SetupParts setup={setup} value={parts} onChange={setParts} />
        ) : (
          <PickSetup onPick={(s) => (setSetup(s), setParts(usualParts(s)), setWrong(""))} wrong={setWrong} />
        )}
        {wrong && (
          <p role="alert" className="text-sm text-destructive">
            {wrong}
          </p>
        )}
        {setup && (
          <DialogFooter>
            <Button disabled={busy || !parts.length} onClick={() => void bring()}>
              {busy && <Spinner />} Add to my draft
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
