import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { DEFAULT_CONSENT, DEFAULT_IDENTITY, startAdapter, type Adapter, type ConsentItem, type IdentityItem } from "@fluxwren/consent";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PageHeader } from "@/app/shell";
import type { Config } from "@/lib/api";
import { SavedInput } from "@/lib/saved-input";
import { can, Failed, useDraft, useWorkspace } from "@/lib/workspace";
import { Section } from "./settings";

type Kind = Adapter["adapter"];

const TOOLS: Record<Kind, { label: string; help: string; ids?: string }> = {
  none: { label: "No consent banner", help: "Every visitor gets the purposes ticked here as the page loads. Only for sites where no law asks for consent." },
  api: { label: "Our own banner", help: "Your banner calls fluxwren.consent() with the purposes the visitor chose, on every page and on every change." },
  tcf: { label: "An IAB TCF banner", help: "Read from the banner's __tcfapi. A purpose here is granted when the visitor consents to every TCF purpose listed for it.", ids: "TCF purpose numbers, such as 1, 8" },
  gpp: { label: "An IAB GPP banner", help: "Read from the banner's __gpp. European visitors use the TCF numbers. A US visitor's opt-out of sale, sharing or targeted ads withdraws the purposes ticked below.", ids: "TCF purpose numbers, such as 1, 8" },
  gcm: { label: "Google consent mode", help: "Read from the consent calls your banner makes with gtag. A purpose here is granted when every signal listed for it is granted.", ids: "analytics_storage, ad_storage, ad_user_data, ad_personalization, functionality_storage, personalization_storage, security_storage" },
  onetrust: { label: "OneTrust", help: "Read from OneTrust's active groups. A purpose here is granted when the visitor allows every group listed for it.", ids: "Group ids, such as C0002" },
  cookiebot: { label: "Cookiebot", help: "Read from Cookiebot's consent. A purpose here is granted when every category listed for it is allowed.", ids: "preferences, statistics, marketing" },
};

const PURPOSE = /^[a-z][a-z0-9_]{0,39}$/;

// Destinations and visitor id settings that need a purpose, by name.
function usesOf(config: Config, identity: IdentityItem, purpose: string): string[] {
  const uses = Object.entries(config.destinations)
    .filter(([, d]) => d.purposes.includes(purpose))
    .map(([name]) => `the ${name} destination`);
  if (identity.purpose === purpose) uses.push("the visitor id");
  if (identity.clickIds.purpose === purpose) uses.push("ad click ids");
  return uses;
}

export function ConsentPage() {
  const { ws } = useWorkspace();
  const draft = useDraft();
  const edit = can(ws, "edit");
  if (draft.error) return <Failed error={draft.error} retry={() => draft.refetch()} />;
  if (!draft.data) return null;
  const config = draft.data.config;
  const consent = (config.consent as ConsentItem | undefined) ?? DEFAULT_CONSENT;
  const identity = (config.identity as IdentityItem | undefined) ?? DEFAULT_IDENTITY;

  // Writes an item to the draft only when it changed, so an untouched one stays out of the diff.
  const change = (fn: (c: ConsentItem, i: IdentityItem) => void) =>
    draft.save.mutate((cfg) => {
      const before = { c: (cfg.consent as ConsentItem | undefined) ?? DEFAULT_CONSENT, i: (cfg.identity as IdentityItem | undefined) ?? DEFAULT_IDENTITY };
      const c = structuredClone(before.c);
      const i = structuredClone(before.i);
      fn(c, i);
      if (JSON.stringify(c) !== JSON.stringify(before.c)) cfg.consent = c;
      if (JSON.stringify(i) !== JSON.stringify(before.i)) cfg.identity = i;
      return cfg;
    });

  function remove(p: string) {
    const uses = usesOf(config, identity, p);
    if (uses.length) return toast.error(`${p} is still needed by ${uses.join(", ")}. Change those first.`);
    change((c) => {
      c.purposes = c.purposes.filter((x) => x !== p);
      c.gpc.deny = c.gpc.deny.filter((x) => x !== p);
      if ("map" in c.adapter) delete c.adapter.map[p];
      if (c.adapter.adapter === "none") c.adapter.granted = c.adapter.granted.filter((x) => x !== p);
      if (c.adapter.adapter === "gpp") c.adapter.optOut = c.adapter.optOut.filter((x) => x !== p);
    });
  }

  return (
    <>
      <PageHeader title="Consent" lede="What visitors can agree to, where their answer comes from, and what each answer allows. Changes go to the draft and need approval where approvals are on." />
      <div className="grid gap-14">
        <Section id="purposes" title="Purposes" lede="Necessary is always granted. Each destination names the purposes it needs, and gets an event only when all of them are granted.">
          <ul className="mb-4 flex max-w-2xl flex-wrap gap-2">
            {["necessary", ...consent.purposes].map((p) => (
              <li key={p} className="flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-sm">
                {p}
                {p !== "necessary" && edit && (
                  <button type="button" aria-label={`Remove ${p}`} className="ml-1 text-muted-foreground hover:text-foreground" onClick={() => remove(p)}>
                    ×
                  </button>
                )}
              </li>
            ))}
          </ul>
          {edit && <AddPurpose taken={["necessary", ...consent.purposes]} add={(p) => change((c) => void c.purposes.push(p))} />}
        </Section>

        <Section id="tool" title="Consent banner" lede={TOOLS[consent.adapter.adapter].help}>
          <div className="grid max-w-xl gap-6">
            <div className="grid gap-2">
              <Label htmlFor="adapter">Where the answer comes from</Label>
              <Select value={consent.adapter.adapter} disabled={!edit} onValueChange={(v) => change((c) => void (c.adapter = startAdapter(v as Kind, c.purposes)))}>
                <SelectTrigger id="adapter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(TOOLS).map(([k, t]) => (
                    <SelectItem key={k} value={k}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-sm text-muted-foreground">Changing it starts the mapping below again from the banner's usual ids.</p>
            </div>
            <Mapping consent={consent} edit={edit} change={change} />
          </div>
        </Section>

        <Section id="gpc" title="Global Privacy Control" lede="A browser that sends the Global Privacy Control signal never grants these, whatever its banner answer says.">
          <Ticks purposes={consent.purposes} ticked={consent.gpc.deny} edit={edit} label={(p) => `GPC withdraws ${p}`} set={(next) => change((c) => void (c.gpc.deny = next))} />
        </Section>

        <Section id="visitor" title="Visitor id" lede="The fw_id cookie keeps a visitor's id across pages and visits, and lets your backend's events share it. It is set only once the visitor grants this purpose.">
          <div className="grid max-w-xl gap-6">
            <PurposeSelect id="identity" label="Keep the visitor id with" value={identity.purpose} purposes={consent.purposes} edit={edit} set={(p) => change((_, i) => void (i.purpose = p))} />
            <PurposeSelect
              id="clicks"
              label="Keep ad click ids (gclid, fbclid and the rest) for 90 days with"
              value={identity.clickIds.purpose}
              purposes={consent.purposes}
              edit={edit}
              set={(p) => change((_, i) => void (i.clickIds.purpose = p))}
            />
            <div className="grid gap-2">
              <Label htmlFor="param">Your own link parameter for the Google click id</Label>
              <SavedInput
                id="param"
                saved={identity.clickIds.param ?? ""}
                disabled={!edit}
                placeholder="gc_id"
                onSave={(text) => {
                  const param = text.trim();
                  if (param !== (identity.clickIds.param ?? "")) change((_, i) => void (param ? (i.clickIds.param = param) : delete i.clickIds.param));
                }}
              />
              <p className="text-sm text-muted-foreground">Safari removes gclid from links. Add the same value under this name in your Google Ads tracking template and it is read instead.</p>
            </div>
          </div>
        </Section>
      </div>
    </>
  );
}

function AddPurpose({ taken, add }: { taken: string[]; add: (p: string) => void }) {
  const [name, setName] = useState("");
  const [problem, setProblem] = useState("");
  function submit(e: FormEvent) {
    e.preventDefault();
    const p = name.trim();
    if (!PURPOSE.test(p)) return setProblem("Use lowercase letters, digits and _, starting with a letter.");
    if (taken.includes(p)) return setProblem(`${p} is already a purpose.`);
    add(p);
    setName("");
    setProblem("");
  }
  return (
    <form onSubmit={submit} className="flex max-w-md flex-wrap items-start gap-2">
      <div className="grid flex-1 gap-1">
        <Input aria-label="New purpose" placeholder="support_chat" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={problem ? true : undefined} aria-describedby="purpose-problem" />
        <p id="purpose-problem" className="text-sm text-fault" role={problem ? "alert" : undefined}>
          {problem}
        </p>
      </div>
      <Button type="submit" variant="outline">
        Add purpose
      </Button>
    </form>
  );
}

function Mapping({ consent, edit, change }: { consent: ConsentItem; edit: boolean; change: (fn: (c: ConsentItem) => void) => void }) {
  const a = consent.adapter;
  if (a.adapter === "api")
    return (
      <pre className="overflow-x-auto rounded-md bg-secondary px-4 py-3 font-mono text-sm">{`fluxwren.consent(["${consent.purposes[0] ?? "analytics"}"]); // the purposes the visitor chose`}</pre>
    );
  if (a.adapter === "none")
    return (
      <div className="grid gap-2">
        <p className="text-sm font-medium">Granted to every visitor</p>
        <Ticks purposes={consent.purposes} ticked={a.granted} edit={edit} label={(p) => `Grant ${p}`} set={(next) => change((c) => void ((c.adapter as typeof a).granted = next))} />
      </div>
    );
  const numbers = a.adapter === "tcf" || a.adapter === "gpp";
  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">{TOOLS[a.adapter].ids}. A purpose left empty is never granted.</p>
      {consent.purposes.map((p) => (
        <div key={p} className="grid gap-1.5 sm:grid-cols-[10rem_1fr] sm:items-center">
          <Label htmlFor={`map-${p}`} className="font-mono">
            {p}
          </Label>
          <SavedInput
            id={`map-${p}`}
            saved={(a.map[p] ?? []).join(", ")}
            disabled={!edit}
            onSave={(text) => {
              const ids = text.split(",").map((x) => x.trim()).filter(Boolean);
              const next = numbers ? ids.map(Number) : ids;
              if (next.join() === (a.map[p] ?? []).join()) return;
              change((c) => {
                const map = (c.adapter as { map: Record<string, unknown[]> }).map;
                if (next.length) map[p] = next;
                else delete map[p];
              });
            }}
          />
        </div>
      ))}
      {a.adapter === "gpp" && (
        <div className="grid gap-2">
          <p className="text-sm font-medium">Withdrawn by a US opt-out</p>
          <Ticks purposes={consent.purposes} ticked={a.optOut} edit={edit} label={(p) => `A US opt-out withdraws ${p}`} set={(next) => change((c) => void ((c.adapter as typeof a).optOut = next))} />
        </div>
      )}
    </div>
  );
}

function Ticks({ purposes, ticked, edit, label, set }: { purposes: string[]; ticked: string[]; edit: boolean; label: (p: string) => string; set: (next: string[]) => void }) {
  return (
    <ul className="grid gap-2">
      {purposes.map((p) => (
        <li key={p}>
          <label className="flex items-center gap-2 font-mono text-sm">
            <Checkbox checked={ticked.includes(p)} disabled={!edit} aria-label={label(p)} onCheckedChange={(on) => set(on ? [...ticked, p] : ticked.filter((x) => x !== p))} />
            {p}
          </label>
        </li>
      ))}
    </ul>
  );
}

function PurposeSelect({ id, label, value, purposes, edit, set }: { id: string; label: string; value: string; purposes: string[]; edit: boolean; set: (p: string) => void }) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} disabled={!edit} onValueChange={set}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {purposes.map((p) => (
            <SelectItem key={p} value={p}>
              {p}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
