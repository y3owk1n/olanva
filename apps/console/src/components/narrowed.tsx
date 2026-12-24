import type { SavedFilter as Saved } from "@olanva/api-types";
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bookmark, Check, ListFilter, X } from "lucide-react";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { call, get } from "@/lib/api";
import { FACTS, factName, type Fact, type Only } from "@/lib/insights";
import { can, showError, useWorkspace } from "@/lib/workspace";

const same = (a: Only, b: Only) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

// B318: what the page is narrowed to, each one tap from gone. B338: and the filters someone named.
export function Narrowed({
  only,
  narrow,
  pick,
}: {
  only: Only;
  narrow: (f: Fact, v: string | null) => void;
  pick: (only: Only) => void;
}) {
  const { ws, path } = useWorkspace();
  const saved =
    useQuery({
      queryKey: ["filters", path],
      enabled: !ws.shared,
      queryFn: () => get<{ filters: Saved[] }>(`${path}/filters`).then((r) => r.filters),
    }).data ?? [];
  const facts = Object.entries(only) as [Fact, string][];
  const mine = saved.find((s) => same(s.only, only));
  if (!facts.length && !saved.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 print:gap-1">
      {facts.length > 0 && (
        <ul aria-label="Only showing" className="contents">
          {facts.map(([f, v]) => (
            <li
              key={f}
              className="inline-flex h-8 max-w-full items-center gap-1 rounded-md bg-primary pl-3 pr-1 text-sm text-primary-foreground"
            >
              <span className="opacity-75">{FACTS[f]}</span>
              <span className="truncate font-medium">{factName(f, v)}</span>
              <Button
                variant="ghost"
                size="icon"
                className="size-6 text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
                aria-label={`Stop showing only ${factName(f, v)}`}
                onClick={() => narrow(f, null)}
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {facts.length > 0 && !mine && !ws.shared && can(ws, "edit") && <Save only={only} />}
      {saved.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="text-muted-foreground print:hidden">
              <ListFilter /> {mine ? mine.name : "Saved filters"}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-w-80">
            {saved.map((s) => (
              <DropdownMenuItem key={s.id} onSelect={() => pick(s.only)}>
                <Check className={s === mine ? "" : "opacity-0"} aria-hidden />{" "}
                <span className="truncate">{s.name}</span>
              </DropdownMenuItem>
            ))}
            {mine && can(ws, "edit") && <Forget saved={mine} />}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

function Forget({ saved }: { saved: Saved }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  return (
    <DropdownMenuItem
      variant="destructive"
      onSelect={() =>
        void call("DELETE", `${path}/filters/${saved.id}`).then(
          () => qc.invalidateQueries({ queryKey: ["filters", path] }),
          showError,
        )
      }
    >
      <X aria-hidden /> Forget {saved.name}
    </DropdownMenuItem>
  );
}

function Save({ only }: { only: Only }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void call("POST", `${path}/filters`, { name: new FormData(e.currentTarget).get("name"), only }).then(async () => {
      setOpen(false);
      await qc.invalidateQueries({ queryKey: ["filters", path] });
    }, showError);
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="text-muted-foreground print:hidden">
          <Bookmark /> Save this filter
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Save this filter" align="start" className="w-72">
        <form onSubmit={submit} className="grid gap-3">
          <TextField
            label="What you call it"
            name="name"
            placeholder="Malaysia on phones"
            hint="Everyone here can pick it."
            required
            maxLength={60}
            autoFocus
          />
          <Button type="submit" size="sm" className="justify-self-end">
            Save
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
