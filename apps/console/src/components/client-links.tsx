import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as LinkIcon } from "lucide-react";
import { Confirm } from "@/components/confirm";
import { CopyButton } from "@/components/copy-button";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { call, get } from "@/lib/api";
import { ago } from "@/lib/format";
import { showError, useWorkspace } from "@/lib/workspace";

type Share = { id: string; name: string; url: string; spend: boolean; until: string | null; createdBy: string; seenAt: string | null; over: boolean };

// B323: Performance for a client or a boss who has no account, by a link that can be turned off.
export function ClientLinks() {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ["shares", path], enabled: open, queryFn: () => get<{ shares: Share[] }>(`${path}/shares`).then((r) => r.shares) });
  const again = () => qc.invalidateQueries({ queryKey: ["shares", path] });
  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const until = String(f.get("until") ?? "");
    try {
      await call("POST", `${path}/shares`, { name: f.get("name"), spend: f.get("spend") === "on", until: until ? new Date(`${until}T23:59:59`).toISOString() : null });
      form.reset();
      await again();
    } catch (err) {
      showError(err);
    }
  }
  const day = (at: string) => new Date(at).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="print:hidden">
          <LinkIcon /> Client link
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Show this to a client</DialogTitle>
          <DialogDescription>Anyone with the link sees these numbers, live, without an account. Never who your customers are, and nothing they can change.</DialogDescription>
        </DialogHeader>
        {(q.data?.length ?? 0) > 0 && (
          <ul aria-label="Client links" className="divide-y rounded-lg border">
            {q.data!.map((s) => (
              <li key={s.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{s.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {s.over ? "Ended" : s.seenAt ? `Opened ${ago(s.seenAt)}` : "Not opened yet"}
                    {s.until && `, ${s.over ? "" : "until "}${day(s.until)}`}
                    {s.spend && ", with ad spend"}
                  </p>
                </div>
                {!s.over && <CopyButton value={s.url} label={`Copy the link for ${s.name}`} text="Copy" />}
                <Confirm title={`Turn off the link for ${s.name}?`} description="Whoever has it sees nothing from then on." action="Turn off" onConfirm={() => void call("DELETE", `${path}/shares/${s.id}`).then(again, showError)}>
                  <Button variant="ghost" size="sm">
                    Turn off
                  </Button>
                </Confirm>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={add} className="grid gap-4">
          <TextField label="Who is it for" name="name" placeholder="Acme's marketing team" required maxLength={100} />
          <TextField label="Last day, if it ends" name="until" type="date" min={new Date().toLocaleDateString("en-CA")} />
          <Field orientation="horizontal">
            <Checkbox id="share-spend" name="spend" />
            <FieldLabel htmlFor="share-spend" className="font-normal">
              Show what the ads cost
            </FieldLabel>
          </Field>
          <Button type="submit" className="justify-self-end">
            Make a link
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
