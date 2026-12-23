import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { call, get, type Source, type SourceHealth } from "@/lib/api";
import { count, homeOf } from "@/lib/format";
import { can, showError, useWorkspace } from "@/lib/workspace";

// B315: what is left out of every number: bots by themselves, and the team by saying who they are.
export function NotCounted({ source }: { source: Source }) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["source-health", path, source.id],
    queryFn: () => get<SourceHealth>(`${path}/sources/${source.id}/health`),
    staleTime: 30_000,
  });
  const [wrong, setWrong] = useState("");
  const manage = can(ws, "manage");
  const sum = (k: "bots" | "own") => (q.data?.days ?? []).reduce((n, d) => n + d[k], 0);
  const [bots, own] = [sum("bots"), sum("own")];
  const home = homeOf(source.origins);
  async function save(ignore: string[], done: string) {
    setWrong("");
    try {
      await call("PATCH", `${path}/sources/${source.id}`, { ignore });
      await qc.invalidateQueries({ queryKey: ["sources", path] });
      toast.success(done);
      return true;
    } catch (err) {
      if (/not valid/.test((err as Error).message))
        setWrong("That isn't an address. It looks like 203.0.113.7, or 203.0.113.0/24 for a range.");
      else showError(err);
      return false;
    }
  }
  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const at = String(new FormData(form).get("at")).trim();
    if (await save([...source.ignore, at], `Visits from ${at} are left out from now on`)) form.reset();
  }
  return (
    <div className="grid gap-5 text-sm">
      <p>
        {bots || own ? (
          <>
            In the last 30 days, <span className="font-semibold">{count(bots)}</span> events from bots
            {own > 0 && (
              <>
                {" "}
                and <span className="font-semibold">{count(own)}</span> from your own addresses
              </>
            )}{" "}
            were left out.
          </>
        ) : (
          "Search engines, monitors and other bots are left out by themselves."
        )}
      </p>
      {home && (
        <div>
          <p className="font-medium">Your own visits</p>
          <p className="mt-0.5 mb-2.5 text-muted-foreground">
            Open your site with this once in each browser you use, and it stops counting there.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <a href={`${home}/#ol-count=off`} target="_blank" rel="noreferrer">
                Leave this browser out <ExternalLink />
              </a>
            </Button>
            <Button asChild variant="ghost" size="sm">
              <a href={`${home}/#ol-count=on`} target="_blank" rel="noreferrer">
                Count it again
              </a>
            </Button>
          </div>
        </div>
      )}
      <div>
        <p className="font-medium">A whole office</p>
        <p className="mt-0.5 mb-2.5 text-muted-foreground">
          By its internet address. Whoever looks after the network knows it.
        </p>
        {source.ignore.length > 0 && (
          <ul aria-label="Addresses left out" className="mb-2.5 flex flex-wrap gap-2">
            {source.ignore.map((x) => (
              <li key={x} className="inline-flex h-8 items-center gap-1 rounded-md border pl-3 pr-1 font-mono text-xs">
                {x}
                {manage && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-6"
                    aria-label={`Count ${x} again`}
                    onClick={() =>
                      void save(
                        source.ignore.filter((y) => y !== x),
                        `Visits from ${x} count again`,
                      )
                    }
                  >
                    <X />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {manage && (
          <form onSubmit={add} className="flex max-w-sm gap-2">
            <Input
              name="at"
              aria-label="Address to leave out"
              placeholder="203.0.113.7"
              required
              className="font-mono text-sm"
            />
            <Button type="submit" variant="outline">
              Leave out
            </Button>
          </form>
        )}
        {wrong && (
          <p role="alert" className="mt-2 text-destructive">
            {wrong}
          </p>
        )}
      </div>
    </div>
  );
}
