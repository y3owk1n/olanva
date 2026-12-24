import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bell, BellRing } from "lucide-react";
import { useEffect, useRef } from "react";
import { Confirm } from "@/components/confirm";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { call } from "@/lib/api";
import { ago } from "@/lib/format";
import { Failed, can, showError, useWorkspace } from "@/lib/workspace";
import { AlertForm } from "@/pages/health/alert-form";
import { useAlerts, watches } from "@/pages/health/watch";
import { lost } from "@/lib/missing";

export function Alerts() {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const q = useAlerts();
  const remove = useMutation({
    mutationFn: (id: string) => call("DELETE", `${path}/alert-rules/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["alerts", path] }),
    onError: showError,
  });
  // Sent here by a link to #alerts, which is only on the page once loaded.
  const heading = useRef<HTMLHeadingElement>(null);
  const loaded = !!q.data;
  useEffect(() => {
    if (loaded && window.location.hash === "#alerts") heading.current?.scrollIntoView({ block: "start" });
  }, [loaded]);
  const rules = q.data?.rules ?? [];
  const open = (q.data?.alerts ?? []).filter((a) => !a.closedAt);

  return (
    <section aria-labelledby="alerts" className="mt-12">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 ref={heading} id="alerts" className="text-lg font-semibold">
            Alerts
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Get an email, or a Slack or Discord message, when something needs a look.
          </p>
        </div>
        {can(ws, "edit") && <AlertForm />}
      </div>
      {open.length > 0 && (
        <div className="mb-4 grid gap-2">
          {open.map((a) => (
            <Alert key={a.id} variant="destructive">
              <BellRing />
              <AlertTitle>{a.message}</AlertTitle>
              <AlertDescription>Since {ago(a.openedAt)}</AlertDescription>
            </Alert>
          ))}
        </div>
      )}
      {lost(q) ? (
        <Failed error={q.error} retry={() => q.refetch()} />
      ) : !q.data ? null : rules.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Bell />
            </EmptyMedia>
            <EmptyTitle>Nobody hears when something breaks</EmptyTitle>
            <EmptyDescription>
              Be told when sales fall, when an ad spends and brings nothing, or when a tool stops taking your events.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ItemGroup aria-label="Alerts" className="rounded-xl border bg-card">
          {rules.map((r, i) => (
            <div role="listitem" key={r.id}>
              {i > 0 && <ItemSeparator />}
              <Item className="rounded-none">
                <ItemMedia variant="icon" className="size-9 rounded-lg text-muted-foreground">
                  <Bell />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{watches(r, ws.kind)}</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    Tells{" "}
                    {[
                      ...r.emails,
                      ...(r.slackHint ? [`${r.chat === "discord" ? "Discord" : "Slack"} (…${r.slackHint})`] : []),
                    ].join(", ") || "no one, it only shows here"}
                  </ItemDescription>
                </ItemContent>
                {can(ws, "edit") && (
                  <ItemActions>
                    <Confirm
                      title="Remove this alert?"
                      description={watches(r, ws.kind)}
                      action="Remove"
                      onConfirm={() => remove.mutate(r.id)}
                    >
                      <Button variant="ghost" size="sm" aria-label={`Remove ${watches(r, ws.kind)}`}>
                        Remove
                      </Button>
                    </Confirm>
                  </ItemActions>
                )}
              </Item>
            </div>
          ))}
        </ItemGroup>
      )}
    </section>
  );
}
