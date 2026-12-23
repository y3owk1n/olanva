import type { Permission } from "@olanva/plugin-kit/permissions";
import { useQueryClient } from "@tanstack/react-query";
import { PackagePlus, SquarePen, Upload } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import { AllowTool } from "@/components/allow-tool";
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
import { Spinner } from "@/components/ui/spinner";
import { type Opened, addFile, addLink, openFile, openLink } from "@/lib/plugin-file";
import { cn } from "@/lib/utils";

// A tool the index doesn't list, made here, or given as a file or a link to one (B284, B285).
export function AddYourOwn({ onPick }: { onPick: (pkg: string) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [linking, setLinking] = useState(false);
  // What was opened: a file, or the link it is read from.
  const [from, setFrom] = useState<File | string>();
  const [seen, setSeen] = useState<Opened>();
  const [wrong, setWrong] = useState("");
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const show = (o: boolean) => {
    setOpen(o);
    if (o) (setLinking(false), setFrom(undefined), setSeen(undefined), setWrong(""));
  };
  async function look(f: File | string | undefined) {
    if (!f) return;
    setWrong("");
    setBusy(true);
    try {
      setSeen(await (typeof f === "string" ? openLink(f) : openFile(f)));
      setFrom(f);
    } catch (err) {
      setWrong(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  async function add(allow: Permission[]) {
    setBusy(true);
    try {
      await (typeof from === "string" ? addLink(from, seen!, allow) : addFile(from!, seen!, allow));
      await qc.invalidateQueries({ queryKey: ["plugins"] });
      setOpen(false);
      onPick(seen!.plugin.package);
    } catch (err) {
      setWrong(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={show}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <PackagePlus /> Add your own
        </Button>
      </DialogTrigger>
      <DialogContent>
        {seen ? (
          <AllowTool
            key={seen.plugin.integrity}
            seen={seen}
            busy={busy}
            wrong={wrong}
            onAllow={(allow) => void add(allow)}
            back={
              <Button variant="ghost" onClick={() => (setSeen(undefined), setWrong(""))}>
                {typeof from === "string" ? "Another link" : "Another file"}
              </Button>
            }
          />
        ) : linking ? (
          <form
            onSubmit={(e: FormEvent<HTMLFormElement>) => {
              e.preventDefault();
              void look(String(new FormData(e.currentTarget).get("link")).trim());
            }}
            className="grid gap-4"
          >
            <DialogHeader>
              <DialogTitle>Add from a link</DialogTitle>
              <DialogDescription>
                For a plugin its maker shares, such as on its GitHub releases page. You see what it does before it is
                added.
              </DialogDescription>
            </DialogHeader>
            <TextField
              label="Link to its file"
              name="link"
              type="url"
              placeholder="https://github.com/acme/plugin/releases/download/v1.0.0/plugin.tgz"
              hint="It ends in .tgz or .json."
              required
              maxLength={2000}
              autoFocus
            />
            {wrong && (
              <p role="alert" className="text-sm text-destructive">
                {wrong}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => (setLinking(false), setWrong(""))}>
                Back
              </Button>
              <Button type="submit" disabled={busy}>
                {busy && <Spinner />} See what it does
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Add your own tool</DialogTitle>
              <DialogDescription>For anything that isn&apos;t listed here.</DialogDescription>
            </DialogHeader>
            <Link
              to="/tools/make"
              className="group flex items-start gap-4 rounded-lg border bg-card p-4 outline-none transition-colors duration-150 hover:border-foreground/30 focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <SquarePen className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
              <span>
                <span className="block font-semibold">Make one</span>
                <span className="block text-sm text-muted-foreground">
                  No code. Say where it takes events and pick what it gets, or paste the example from its docs.
                </span>
              </span>
            </Link>
            <label
              onDragOver={(e) => (e.preventDefault(), setOver(true))}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                void look(e.dataTransfer.files[0]);
              }}
              className={cn(
                "flex cursor-pointer items-start gap-4 rounded-lg border border-dashed p-4 transition-colors duration-150 hover:border-foreground/30 has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50",
                over && "border-flow bg-flow-soft",
              )}
            >
              {busy ? (
                <Spinner className="mt-0.5 size-5 shrink-0" />
              ) : (
                <Upload className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span>
                <span className="block font-semibold">Use a file</span>
                <span className="block text-sm text-muted-foreground">
                  A tool someone shared with you, or a plugin a developer packed. Drop it here, or choose it.
                </span>
              </span>
              <input
                type="file"
                className="sr-only"
                accept=".json,.tgz,.gz,application/json,application/gzip"
                onChange={(e) => {
                  void look(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </label>
            {wrong && (
              <p role="alert" className="text-sm text-destructive">
                {wrong}
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              Or{" "}
              <button
                type="button"
                onClick={() => (setLinking(true), setWrong(""))}
                className="rounded-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                add one from a link
              </button>
              .
            </p>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
