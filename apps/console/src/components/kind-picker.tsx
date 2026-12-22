import { useState } from "react";
import { Handshake, ShoppingBag } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { call, type Workspace } from "@/lib/api";
import type { Side } from "@/lib/insights";
import { can, showError, useWorkspace } from "@/lib/workspace";

const SIDES = [
  { side: "shop", icon: ShoppingBag, title: "Online", says: "People order and pay on your site", label: "Online sales" },
  { side: "leads", icon: Handshake, title: "Through leads", says: "People get in touch, and your team closes the deal", label: "Leads and deals" },
] as const;

// B251: how a workspace sells, one way or both. It decides the numbers and words it opens with.
export function KindPicker({ kind, onChange, disabled = false }: { kind: Workspace["kind"]; onChange: (k: Workspace["kind"]) => void; disabled?: boolean }) {
  const has = (s: Side) => kind === "both" || kind === s;
  const toggle = (s: Side) => {
    const other: Side = s === "shop" ? "leads" : "shop";
    // One of the two always stays.
    onChange(has(s) ? other : has(other) ? "both" : s);
  };
  return (
    <fieldset disabled={disabled}>
      <legend className="mb-2 text-sm font-medium">
        How do you sell? <span className="font-normal text-muted-foreground">Pick both if you do.</span>
      </legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {SIDES.map((k) => (
          <Label
            key={k.side}
            htmlFor={`sells-${k.side}`}
            className="flex cursor-pointer items-start gap-3 rounded-lg border bg-card p-3.5 font-normal transition-colors duration-150 has-disabled:cursor-default has-disabled:opacity-60 has-data-[state=checked]:border-primary has-data-[state=checked]:ring-1 has-data-[state=checked]:ring-primary"
          >
            <k.icon className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{k.title}</span>
              <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{k.says}</span>
            </span>
            <Checkbox id={`sells-${k.side}`} checked={has(k.side)} disabled={disabled} onCheckedChange={() => toggle(k.side)} className="mt-0.5" />
          </Label>
        ))}
      </div>
    </fieldset>
  );
}

// Which side a page shows, for a workspace that sells both ways.
export function SidePicker({ views, side, onChange }: { views: Side[]; side: Side; onChange: (s: Side) => void }) {
  if (views.length < 2) return null;
  return (
    <Tabs value={side} onValueChange={(v) => onChange(v as Side)}>
      <TabsList aria-label="What to show">
        {SIDES.map((s) => (
          <TabsTrigger key={s.side} value={s.side}>
            {s.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

// Events of the side a workspace doesn't show, noticed for it.
export function AlsoSells({ also }: { also: Side | null }) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  if (!also || !can(ws, "manage")) return null;
  const show = async () => {
    setBusy(true);
    try {
      await call("PUT", `${path}/settings`, { kind: "both" });
      await qc.invalidateQueries();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="status" className="mb-6 flex animate-in flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border bg-card px-5 py-4 duration-300 ease-out fade-in">
      <p className="min-w-0 flex-1 basis-72">
        <span className="font-semibold">{also === "leads" ? "You're getting leads too." : "You're getting orders too."}</span> {also === "leads" ? "See them next to your online sales, from first visit to won deal." : "See your online sales next to your leads."}
      </p>
      <Button variant="outline" disabled={busy} onClick={() => void show()}>
        Show {also === "leads" ? "leads and deals" : "online sales"}
      </Button>
    </div>
  );
}
