import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Circle } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { Confirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { type Removal, type Source, call, get } from "@/lib/api";
import { ago, count, sourceName } from "@/lib/format";
import { can, showError, useWorkspace } from "@/lib/workspace";
import { Panel } from "@/pages/sources/panel";

// B342: stops it, and keeps what it brought. What would change is said before it does.
export function Stop({ source, title, pull }: { source: Source; title: string | undefined; pull: boolean }) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [costs, setCosts] = useState(false);
  const manage = can(ws, "manage");
  const q = useQuery({
    queryKey: ["source-removal", path, source.id],
    enabled: manage,
    queryFn: () => get<Removal>(`${path}/sources/${source.id}/removal`),
  });
  if (!manage) return null;
  const r = q.data;
  const name = title ?? sourceName(source.name);
  async function remove() {
    try {
      await call("DELETE", `${path}/sources/${source.id}${costs ? "?costs=remove" : ""}`);
      await qc.invalidateQueries({ queryKey: ["sources", path] });
      if (costs) await qc.invalidateQueries({ queryKey: ["performance", path] });
      void navigate("../../sources", { relative: "path" });
      toast.success(`${sourceName(source.name)} removed`);
    } catch (err) {
      showError(err);
    }
  }
  async function pause(paused: boolean) {
    try {
      await call("PATCH", `${path}/sources/${source.id}`, { paused });
      await qc.invalidateQueries({ queryKey: ["sources", path] });
      toast.success(paused ? `${sourceName(source.name)} is paused` : `${sourceName(source.name)} is on again`);
    } catch (err) {
      showError(err);
    }
  }
  const reads = !!source.cost || pull;
  const list = (names: string[]) => new Intl.ListFormat("en").format(names);
  const kept = source.cost ? "The costs it read stay in your reports." : "Everything it brought stays in your reports.";
  // Each only when it is so for this one.
  const changes = !r
    ? []
    : [
        source.type === "browser"
          ? "Visits stop counting at once, even with the tag still on your site."
          : source.type === "server"
            ? "What your server sends is turned away."
            : source.asks
              ? "Visitors aren't asked any more. Until another banner tells Olanva what they allow, nothing new goes to your tools."
              : source.page
                ? "It stops counting on your site."
                : "Nothing new comes in from it.",
        r.lastDay > 0 &&
          `It is still in use. It sent ${count(r.lastDay)} ${r.lastDay === 1 ? "event" : "events"} in the last day.`,
        r.alone.length > 0 &&
          `${list(r.alone)} ${r.alone.length === 1 ? "comes" : "come"} from nowhere else, so new ones stop showing in Performance and going to your ad tools.`,
        r.tools.length > 0 &&
          `${list(r.tools)} ${r.tools.length === 1 ? "takes" : "take"} events only from here, so ${r.tools.length === 1 ? "it gets" : "they get"} no more.`,
        r.onPage.length > 0 &&
          `${list(r.onPage)} ${r.onPage.length === 1 ? "counts" : "count"} on this site, so ${r.onPage.length === 1 ? "it stops" : "they stop"} too.`,
        r.alerts.length > 0 &&
          `The ${r.alerts.length === 1 ? "alert" : "alerts"} ${list(r.alerts)} ${r.alerts.length === 1 ? "is" : "are"} deleted.`,
        r.keyed
          ? "Its saved key is deleted. To use it again you connect it again."
          : "You can put it back at any time.",
      ].filter((x): x is string => !!x);
  return (
    <Panel
      id="stop"
      title={source.pausedAt ? `Paused ${ago(source.pausedAt)}` : "Pause or remove"}
      lede={
        source.pausedAt
          ? source.asks
            ? "Visitors aren't asked, so nothing new goes to your tools until you resume."
            : `Nothing comes in from it. ${reads ? "When you resume, it reads what changed meanwhile." : "What happens while it is paused isn't counted."}`
          : `Pause it to stop for a while. It keeps its settings${r?.keyed ? " and its key" : ""}, and ${reads ? "catches up when you resume" : source.asks ? "visitors aren't asked meanwhile, so nothing new goes to your tools" : "what happens meanwhile isn't counted"}. Remove it when you're done with it.`
      }
    >
      {r?.waits && (
        <p className="mb-3 text-sm">
          To remove it, first pick another source for {r.waits} under Tracking and publish, as that is taken from here.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant={source.pausedAt ? "default" : "outline"}
          size="sm"
          onClick={() => void pause(!source.pausedAt)}
        >
          {source.pausedAt ? "Resume" : "Pause it"}
        </Button>
        <Confirm
          title={`Remove ${name}?`}
          description={
            <span className="grid gap-3">
              <span>{costs ? "The costs it read leave your reports too." : kept} From now on:</span>
              <span role="list" aria-label="What changes" className="grid gap-1.5 text-foreground">
                {changes.map((x) => (
                  <span role="listitem" key={x} className="flex gap-2">
                    <Circle aria-hidden className="mt-1.5 size-1.5 shrink-0 fill-current" /> {x}
                  </span>
                ))}
              </span>
              {source.cost && (
                <span className="flex items-center gap-2 text-foreground">
                  <Checkbox id="costs-too" checked={costs} onCheckedChange={(v) => setCosts(v === true)} />
                  <label htmlFor="costs-too">Take its costs out of my reports too, as it was the wrong account</label>
                </span>
              )}
            </span>
          }
          action="Remove"
          onConfirm={() => void remove()}
          {...(!source.pausedAt && { instead: { label: "Pause it instead", onClick: () => void pause(true) } })}
        >
          <Button variant="ghost" size="sm" disabled={!r || !!r.waits}>
            Remove it
          </Button>
        </Confirm>
      </div>
    </Panel>
  );
}
