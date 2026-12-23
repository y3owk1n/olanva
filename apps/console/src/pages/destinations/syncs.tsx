import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { SyncLine } from "@/components/sync-line";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { type AudienceStatus, call, get } from "@/lib/api";
import { count, when } from "@/lib/format";
import { showError, useWorkspace } from "@/lib/workspace";

type WarehouseHealth = {
  newestHour: string | null;
  waiting: number;
  failed: number;
  loaded: { events: number; erased: number; blocked: number; noConsent: number };
  lastError: string | null;
};

// B115: the audiences synced here, with what the vendor last reported.
export function SyncedAudiences({ name }: { name: string }) {
  const { path } = useWorkspace();
  const list = useQuery({
    queryKey: ["audiences", path],
    queryFn: () => get<{ audiences: AudienceStatus[] }>(`${path}/audiences`).then((r) => r.audiences),
    refetchInterval: 30_000,
  });
  const here = (list.data ?? []).flatMap((a) =>
    a.destinations.filter((d) => d.destination === name).map((d) => ({ a, d })),
  );
  return (
    <section aria-labelledby="synced">
      <h2 id="synced" className="text-xl font-semibold">
        Audiences
      </h2>
      <p className="mt-1 max-w-2xl text-muted-foreground">
        Members who granted this destination's purposes, matched by the email, phone or user ID the tool takes. Pick
        audiences for it on the{" "}
        <Link to="../../audiences" relative="path" className="underline underline-offset-4">
          Audiences
        </Link>{" "}
        page.
      </p>
      {here.length === 0 ? (
        <p className="mt-4 text-muted-foreground">No published audience syncs here yet.</p>
      ) : (
        <ul className="mt-4 grid gap-3">
          {here.map(({ a, d }) => (
            <li key={a.key}>
              <SyncLine name={a.name} d={d} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// B106: what the warehouse has loaded, and loading hours again.
export function WarehouseLoads({ name, edit }: { name: string; edit: boolean }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const health = useQuery({
    queryKey: ["warehouse", path, name],
    queryFn: () => get<WarehouseHealth>(`${path}/destinations/${name}/warehouse`),
    refetchInterval: 30_000,
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  async function reload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const at = (k: string) => new Date(String(f.get(k))).toISOString();
    setBusy(true);
    try {
      const r = await call<{ files: number }>("POST", `${path}/destinations/${name}/warehouse/reload`, {
        from: at("from"),
        to: at("to"),
      });
      toast.success(
        r.files
          ? `Loading ${r.files} files again. Rows already there stay once.`
          : "Nothing was loaded in those hours yet. Older hours are listed on the next run.",
      );
      await qc.invalidateQueries({ queryKey: ["warehouse", path, name] });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  const h = health.data;
  const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  // The end of this hour, so the hour still loading is in.
  const now = new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000);
  return (
    <section aria-labelledby="wh-loading" className="grid gap-6">
      <div>
        <h2 id="wh-loading" className="mb-1 font-semibold">
          Loading
        </h2>
        <p className="text-muted-foreground text-sm">
          Every event a visitor allowed goes in about a minute after it arrives. People follow within 15 minutes of a
          change.
        </p>
      </div>
      {!h ? (
        <p className="text-sm">
          {health.isLoading ? "Loading." : "Nothing loaded yet. The first load starts within a minute of publishing."}
        </p>
      ) : (
        <dl className="grid grid-cols-2 gap-x-8 gap-y-3 text-sm sm:grid-cols-3">
          {(
            [
              ["Events in it", count(h.loaded.events)],
              ["Up to", h.newestHour ? when(h.newestHour) : "Nothing yet"],
              ["Hours still to load", h.waiting],
              ["Hours that failed", h.failed],
              ["Held back by your list or consent", h.loaded.blocked + h.loaded.noConsent],
              ["Left out, as the person was erased", h.loaded.erased],
            ] as [string, string | number][]
          )
            .filter(([, v]) => v !== 0)
            .map(([k, v]) => (
              <div key={k}>
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="font-medium">{typeof v === "number" ? count(v) : v}</dd>
              </div>
            ))}
          {h.lastError && (
            <div className="col-span-full">
              <dt className="text-muted-foreground">Last error</dt>
              <dd className="font-mono text-[13px] break-words">{h.lastError}</dd>
            </div>
          )}
        </dl>
      )}
      {edit && (
        <form onSubmit={reload} className="grid gap-3">
          <h3 className="font-medium">Load hours again</h3>
          <p className="text-muted-foreground text-sm">
            For when something was missed. Nothing is ever in it twice, and erased people stay out.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid gap-1">
              <Label htmlFor="wh-from">From</Label>
              <Input
                id="wh-from"
                name="from"
                type="datetime-local"
                required
                defaultValue={local(new Date(now.getTime() - 24 * 3_600_000))}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="wh-to">To</Label>
              <Input id="wh-to" name="to" type="datetime-local" required defaultValue={local(now)} />
            </div>
            <Button type="submit" disabled={busy}>
              Load again
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
