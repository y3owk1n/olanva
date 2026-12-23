import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal } from "lucide-react";
import { Confirm } from "@/components/confirm";
import { CopyButton } from "@/components/copy-button";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { call, get } from "@/lib/api";
import { count } from "@/lib/format";
import { can, showError, useWorkspace } from "@/lib/workspace";

export type ShortLink = {
  id: string;
  url: string;
  name: string;
  to: string;
  createdAt: string;
  clicks: number;
  recent: number;
};
export function useShortLinks() {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["short-links", path],
    queryFn: () => get<{ links: ShortLink[] }>(`${path}/short-links`).then((r) => r.links),
  });
}
const bare = (url: string) => url.replace(/^https?:\/\//, "");

// B325: the short links made so far, with how often each was opened.
export function ShortLinks() {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const links = useShortLinks().data ?? [];
  const [changing, setChanging] = useState<ShortLink>();
  const [removing, setRemoving] = useState<ShortLink>();
  if (!links.length) return null;
  const edits = can(ws, "edit");
  const again = () => qc.invalidateQueries({ queryKey: ["short-links", path] });
  async function change(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      await call("PATCH", `${path}/short-links/${changing!.id}`, { to: new FormData(e.currentTarget).get("to") });
      await again();
      setChanging(undefined);
    } catch (err) {
      showError(err);
    }
  }
  return (
    <section aria-labelledby="short-links" className="mt-6 rounded-xl border bg-card pb-2">
      <h2 id="short-links" className="px-5 pt-5 text-xl font-semibold md:px-6 md:pt-6">
        Short links
      </h2>
      <div className="mt-3 overflow-x-auto">
        <Table aria-label="Short links">
          <TableHeader>
            <TableRow>
              <TableHead className="pl-5 md:pl-6">Link</TableHead>
              <TableHead className="text-right">Last 30 days</TableHead>
              <TableHead className="text-right">All clicks</TableHead>
              <TableHead className="w-0 pr-5">
                <span className="sr-only">What to do</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {links.map((l) => (
              <TableRow key={l.id}>
                <TableCell className="max-w-[18rem] pl-5 sm:max-w-[30rem] md:pl-6">
                  <span className="block truncate font-medium">{bare(l.url)}</span>
                  <span className="block truncate text-xs text-muted-foreground" title={l.to}>
                    {l.name}, opens {bare(l.to)}
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums">{count(l.recent)}</TableCell>
                <TableCell className="text-right font-medium tabular-nums">{count(l.clicks)}</TableCell>
                <TableCell className="pr-3 md:pr-4">
                  <span className="flex items-center justify-end">
                    <CopyButton value={l.url} label={`Copy ${bare(l.url)}`} />
                    {edits && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" aria-label={`More for ${bare(l.url)}`}>
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => setChanging(l)}>Change where it opens</DropdownMenuItem>
                          <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(l)}>
                            Remove
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Dialog open={!!changing} onOpenChange={(o) => !o && setChanging(undefined)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change where it opens</DialogTitle>
            <DialogDescription>
              {changing && bare(changing.url)} stays the same, so what you printed or posted still works.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={change} className="grid gap-4">
            <TextField label="Opens" name="to" type="url" defaultValue={changing?.to} required />
            <Button type="submit" className="justify-self-end">
              Save
            </Button>
          </form>
        </DialogContent>
      </Dialog>
      <Confirm
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(undefined)}
        title={`Remove ${removing ? bare(removing.url) : ""}?`}
        description="Anyone who opens it from then on finds nothing, wherever it was shared or printed."
        action="Remove"
        onConfirm={() => void call("DELETE", `${path}/short-links/${removing!.id}`).then(again, showError)}
      />
    </section>
  );
}
