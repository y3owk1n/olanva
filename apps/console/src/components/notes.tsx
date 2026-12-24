import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { StickyNote, X } from "lucide-react";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { call } from "@/lib/api";
import type { Note } from "@/lib/insights";
import { can, showError, useWorkspace } from "@/lib/workspace";

const said = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("en", { day: "numeric", month: "short" });

// B322: what happened on a day, so a rise or a dip explains itself later.
export function AddNote() {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  if (!can(ws, "edit")) return null;
  const today = new Date().toLocaleDateString("en-CA");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await call("POST", `${path}/notes`, { day: f.get("day"), text: f.get("text") });
      await qc.invalidateQueries({ queryKey: ["notes", path] });
      setOpen(false);
    } catch (err) {
      showError(err);
    }
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1.5 rounded-sm outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 print:hidden"
        >
          <StickyNote className="size-3.5" /> Add a note
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label="Add a note" align="end" className="w-72">
        <form onSubmit={submit} className="grid gap-3">
          <TextField label="What happened" name="text" placeholder="Sale started" required maxLength={200} autoFocus />
          <TextField label="On" name="day" type="date" defaultValue={today} required />
          <Button type="submit" size="sm" className="justify-self-end">
            Add it
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export function NoteList({ notes }: { notes: Note[] }) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  return (
    <ul aria-label="Notes" className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 border-t px-1 pt-3 text-sm">
      {notes.map((n) => (
        <li key={n.id} title={ws.shared ? undefined : `By ${n.by}`} className="group flex items-center gap-1.5">
          <span className="text-muted-foreground">{said(n.day)}</span> {n.text}
          {can(ws, "edit") && (
            <Button
              variant="ghost"
              size="icon"
              className="size-6 text-muted-foreground print:hidden"
              aria-label={`Remove the note ${n.text}`}
              onClick={() =>
                void call("DELETE", `${path}/notes/${n.id}`).then(
                  () => qc.invalidateQueries({ queryKey: ["notes", path] }),
                  showError,
                )
              }
            >
              <X />
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
