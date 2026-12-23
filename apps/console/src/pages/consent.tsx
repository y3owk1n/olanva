import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import {
  DEFAULT_CONSENT,
  DEFAULT_IDENTITY,
  startAdapter,
  type Adapter,
  type ConsentItem,
  type IdentityItem,
} from "@olanva/consent";
import { Check, X } from "lucide-react";
import { Reveal } from "@/components/reveal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PageHeader } from "@/app/shell";
import type { Config } from "@/lib/api";
import { SavedInput } from "@/lib/saved-input";
import { purposeLabel } from "@/lib/format";
import { useItemNames } from "@/lib/item-names";
import { useSources } from "@/pages/sources";
import { can, Failed, useDraft, useWorkspace } from "@/lib/workspace";

type Kind = Adapter["adapter"];

export const TOOLS: Record<Kind, { label: string; help: string; ids?: string }> = {
  none: {
    label: "No consent banner",
    help: "Every visitor gets the purposes ticked here as the page loads. Only for sites where no law asks for consent.",
  },
  api: {
    label: "Olanva's banner, or our own",
    help: "Olanva shows a banner for you, or your site's own tells Olanva what each visitor chose.",
  },
  tcf: {
    label: "An IAB TCF banner",
    help: "Read from the banner's __tcfapi. A purpose here is granted when the visitor consents to every TCF purpose listed for it.",
    ids: "TCF purpose numbers, such as 1, 8",
  },
  gpp: {
    label: "An IAB GPP banner",
    help: "Read from the banner's __gpp. European visitors use the TCF numbers. A US visitor's opt-out of sale, sharing or targeted ads withdraws the purposes ticked below.",
    ids: "TCF purpose numbers, such as 1, 8",
  },
  gcm: {
    label: "Google consent mode",
    help: "Read from the consent calls your banner makes with gtag. A purpose here is granted when every signal listed for it is granted.",
    ids: "analytics_storage, ad_storage, ad_user_data, ad_personalization, functionality_storage, personalization_storage, security_storage",
  },
  onetrust: {
    label: "OneTrust",
    help: "Read from OneTrust's active groups. A purpose here is granted when the visitor allows every group listed for it.",
    ids: "Group ids, such as C0002",
  },
  cookiebot: {
    label: "Cookiebot",
    help: "Read from Cookiebot's consent. A purpose here is granted when every category listed for it is allowed.",
    ids: "preferences, statistics, marketing",
  },
};

const PURPOSE = /^[a-z][a-z0-9_]{0,39}$/;

// What a yes is usually asked for. A purpose someone added has no line of its own.
const ABOUT: Record<string, string> = {
  analytics: "Counting visits and seeing what people do",
  marketing: "Ads, and showing them to the right people",
  personalization: "Changing what a visitor sees to suit them",
};

// Destinations and visitor id settings that need a purpose, by name.
function usesOf(config: Config, identity: IdentityItem, purpose: string, names: Record<string, string>): string[] {
  const uses = Object.entries(config.destinations)
    .filter(([, d]) => d.purposes.includes(purpose))
    .map(([name]) => names[`destinations.${name}`] ?? name);
  if (identity.purpose === purpose) uses.push("the visitor id");
  if (identity.clickIds.purpose === purpose) uses.push("ad click ids");
  return uses;
}

export function ConsentPage() {
  const { ws } = useWorkspace();
  const draft = useDraft();
  const names = useItemNames();
  const edit = can(ws, "edit");
  if (draft.error) return <Failed error={draft.error} retry={() => draft.refetch()} />;
  if (!draft.data) return null;
  const config = draft.data.config;
  const consent = (config.consent as ConsentItem | undefined) ?? DEFAULT_CONSENT;
  const identity = (config.identity as IdentityItem | undefined) ?? DEFAULT_IDENTITY;

  // Writes an item to the draft only when it changed, so an untouched one stays out of the diff.
  const change = (fn: (c: ConsentItem, i: IdentityItem) => void) =>
    draft.save.mutate((cfg) => {
      const before = {
        c: (cfg.consent as ConsentItem | undefined) ?? DEFAULT_CONSENT,
        i: (cfg.identity as IdentityItem | undefined) ?? DEFAULT_IDENTITY,
      };
      const c = structuredClone(before.c);
      const i = structuredClone(before.i);
      fn(c, i);
      if (JSON.stringify(c) !== JSON.stringify(before.c)) cfg.consent = c as NonNullable<Config["consent"]>;
      if (JSON.stringify(i) !== JSON.stringify(before.i)) cfg.identity = i as NonNullable<Config["identity"]>;
      return cfg;
    });

  function remove(p: string) {
    const uses = usesOf(config, identity, p, names);
    if (uses.length)
      return toast.error(`${purposeLabel(p)} is still needed by ${uses.join(", ")}. Change those first.`);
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
      <PageHeader title="Consent" lede="What visitors say yes to, and which tools that lets through." />
      <div className="grid max-w-3xl gap-4">
        <Panel
          id="purposes"
          title="What a yes lets through"
          lede="A visitor says yes or no to each of these. A tool gets their events only when they said yes to everything it needs."
        >
          <ul className="mb-5 divide-y rounded-lg border" aria-label="Purposes">
            {["necessary", ...consent.purposes].map((p) => {
              const uses = p === "necessary" ? [] : usesOf(config, identity, p, names);
              const open = Object.entries(config.destinations)
                .filter(([, d]) => d.purposes.length === 0)
                .map(([name]) => names[`destinations.${name}`] ?? name);
              const through = p === "necessary" ? open : uses;
              return (
                <li
                  key={p}
                  className="grid grid-cols-[minmax(0,1fr)_2rem] items-start gap-x-4 gap-y-2 px-4 py-3 sm:grid-cols-[17rem_minmax(0,1fr)_2rem]"
                >
                  <div>
                    <p className="font-medium">{purposeLabel(p)}</p>
                    <p className="text-xs text-muted-foreground">
                      {p === "necessary" ? "Always on, never asked" : ABOUT[p]}
                    </p>
                  </div>
                  <ul
                    className="flex flex-wrap gap-1.5 max-sm:col-start-1 max-sm:row-start-2 sm:pt-0.5"
                    aria-label={`${purposeLabel(p)} lets through`}
                  >
                    {through.map((u) => (
                      <li key={u}>
                        <Badge variant="outline" className="h-6 gap-1 font-normal">
                          <Check className="text-flow" aria-hidden />
                          {u
                            .replace(/^the visitor id$/, "Remembering the visitor")
                            .replace(/^ad click ids$/, "Remembering the ad they clicked")}
                        </Badge>
                      </li>
                    ))}
                    {through.length === 0 && (
                      <li className="text-sm text-muted-foreground">
                        {p === "necessary" ? "No tool gets events without a yes" : "Nothing needs this yet"}
                      </li>
                    )}
                  </ul>
                  {p !== "necessary" && edit ? (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Remove ${p}`}
                      className="size-7 text-muted-foreground max-sm:col-start-2 max-sm:row-start-1"
                      onClick={() => remove(p)}
                    >
                      <X />
                    </Button>
                  ) : (
                    <span className="max-sm:hidden" />
                  )}
                </li>
              );
            })}
          </ul>
          {edit && (
            <AddPurpose
              taken={["necessary", ...consent.purposes]}
              add={(p) => change((c) => void c.purposes.push(p))}
            />
          )}
        </Panel>

        <Panel id="tool" title="Consent banner" lede={TOOLS[consent.adapter.adapter].help}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="adapter">Where the answer comes from</FieldLabel>
              <Select
                value={consent.adapter.adapter}
                disabled={!edit}
                onValueChange={(v) => change((c) => void (c.adapter = startAdapter(v as Kind, c.purposes)))}
              >
                <SelectTrigger id="adapter" className="w-full sm:w-72">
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
              <FieldDescription>Changing it starts over with that banner&apos;s usual choices.</FieldDescription>
            </Field>
            <Mapping consent={consent} edit={edit} change={change} />
          </FieldGroup>
        </Panel>

        <Panel
          id="gpc"
          title="Browsers that say no"
          lede="Some browsers ask every site not to share data, a signal called Global Privacy Control. It counts as a no to these, whatever the banner says."
        >
          <Ticks
            purposes={consent.purposes}
            ticked={consent.gpc.deny}
            edit={edit}
            label={(p) => `GPC withdraws ${p}`}
            set={(next) => change((c) => void (c.gpc.deny = next))}
          />
        </Panel>

        <Panel
          id="visitor"
          title="Remembering visitors"
          lede="Knowing it's the same person on their next visit, and which ad they clicked. Neither is kept until the visitor says yes."
        >
          <FieldGroup>
            <PurposeSelect
              id="identity"
              label="Remember a visitor once they say yes to"
              value={identity.purpose}
              purposes={consent.purposes}
              edit={edit}
              set={(p) => change((_, i) => void (i.purpose = p))}
            />
            <PurposeSelect
              id="clicks"
              label="Remember their ad click for 90 days once they say yes to"
              value={identity.clickIds.purpose}
              purposes={consent.purposes}
              edit={edit}
              set={(p) => change((_, i) => void (i.clickIds.purpose = p))}
            />
            <Field>
              <FieldLabel htmlFor="param">Your own link parameter for the Google click id</FieldLabel>
              <SavedInput
                id="param"
                saved={identity.clickIds.param ?? ""}
                disabled={!edit}
                placeholder="gc_id"
                onSave={(text) => {
                  const param = text.trim();
                  if (param !== (identity.clickIds.param ?? ""))
                    change((_, i) => void (param ? (i.clickIds.param = param) : delete i.clickIds.param));
                }}
              />
              <FieldDescription>
                Safari strips gclid from links. Add this parameter to your Google Ads tracking template and it is read
                instead.
              </FieldDescription>
            </Field>
          </FieldGroup>
        </Panel>
      </div>
    </>
  );
}

function Panel({ id, title, lede, children }: { id: string; title: string; lede: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="rounded-xl border bg-card p-5">
      <h2 id={id} className="text-lg font-semibold">
        {title}
      </h2>
      <p className="mt-0.5 mb-4 max-w-[62ch] text-sm text-muted-foreground">{lede}</p>
      {children}
    </section>
  );
}

function AddPurpose({ taken, add }: { taken: string[]; add: (p: string) => void }) {
  const [name, setName] = useState("");
  const [problem, setProblem] = useState("");
  function submit(e: FormEvent) {
    e.preventDefault();
    const p = name
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    if (!PURPOSE.test(p)) return setProblem("Use letters, digits and spaces, starting with a letter.");
    if (taken.includes(p)) return setProblem(`${purposeLabel(p)} is already here.`);
    add(p);
    setName("");
    setProblem("");
  }
  return (
    <form onSubmit={submit} className="flex max-w-md flex-wrap items-start gap-2">
      <Field className="flex-1" data-invalid={problem ? true : undefined}>
        <Input
          aria-label="New purpose"
          placeholder="Support chat"
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-invalid={problem ? true : undefined}
        />
        {problem && <FieldError>{problem}</FieldError>}
      </Field>
      <Button type="submit" variant="outline">
        Add purpose
      </Button>
    </form>
  );
}

function Mapping({
  consent,
  edit,
  change,
}: {
  consent: ConsentItem;
  edit: boolean;
  change: (fn: (c: ConsentItem) => void) => void;
}) {
  const a = consent.adapter;
  if (a.adapter === "api")
    return (
      <>
        <Asking edit={edit} />
        <Reveal label="We have our own banner">
          <p className="mt-2 mb-2 text-sm text-muted-foreground">
            Call it with the purposes the visitor chose, on every page and on every change. Events wait until it is
            called.
          </p>
          <pre className="overflow-x-auto rounded-md bg-secondary px-4 py-3 font-mono text-[13px]">{`olanva.consent(["${consent.purposes[0] ?? "analytics"}"]);`}</pre>
        </Reveal>
      </>
    );
  if (a.adapter === "none")
    return (
      <div className="grid gap-3">
        <p className="text-sm font-medium">Granted to every visitor</p>
        <Ticks
          purposes={consent.purposes}
          ticked={a.granted}
          edit={edit}
          label={(p) => `Grant ${p}`}
          set={(next) => change((c) => void ((c.adapter as typeof a).granted = next))}
        />
      </div>
    );
  const numbers = a.adapter === "tcf" || a.adapter === "gpp";
  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">{TOOLS[a.adapter].ids}. A purpose left empty is never granted.</p>
      {consent.purposes.map((p) => (
        <div key={p} className="grid gap-1.5 sm:grid-cols-[10rem_1fr] sm:items-center">
          <Label htmlFor={`map-${p}`}>{purposeLabel(p)}</Label>
          <SavedInput
            id={`map-${p}`}
            saved={(a.map[p] ?? []).join(", ")}
            disabled={!edit}
            onSave={(text) => {
              const ids = text
                .split(",")
                .map((x) => x.trim())
                .filter(Boolean);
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
          <Ticks
            purposes={consent.purposes}
            ticked={a.optOut}
            edit={edit}
            label={(p) => `A US opt-out withdraws ${p}`}
            set={(next) => change((c) => void ((c.adapter as typeof a).optOut = next))}
          />
        </div>
      )}
    </div>
  );
}

// Olanva's own banner, whether it asks already or can (B360).
function Asking({ edit }: { edit: boolean }) {
  const { ws } = useWorkspace();
  const sources = useSources().data;
  const asking = sources?.find((s) => s.asks);
  if (!sources || (!asking && !edit)) return null;
  return asking ? (
    <p className="text-sm">
      {asking.pausedAt ? "Olanva's banner is paused, so nobody is asked." : "Olanva's banner asks your visitors."}{" "}
      <Link to={`../sources/${asking.id}`} relative="path" className="font-medium underline underline-offset-4">
        Change its words and look
      </Link>
    </p>
  ) : can(ws, "manage") ? (
    <div>
      <Button asChild variant="outline">
        <Link to="../sources?add=consent-banner" relative="path">
          Set up Olanva&apos;s banner
        </Link>
      </Button>
    </div>
  ) : (
    <p className="text-sm text-muted-foreground">No banner yet? An owner can add Olanva&apos;s under Sources.</p>
  );
}

function Ticks({
  purposes,
  ticked,
  edit,
  label,
  set,
}: {
  purposes: string[];
  ticked: string[];
  edit: boolean;
  label: (p: string) => string;
  set: (next: string[]) => void;
}) {
  return (
    <ul className="grid gap-3">
      {purposes.map((p) => (
        <li key={p}>
          <label className="flex items-center gap-2.5 text-sm">
            <Checkbox
              checked={ticked.includes(p)}
              disabled={!edit}
              aria-label={label(p)}
              onCheckedChange={(on) => set(on ? [...ticked, p] : ticked.filter((x) => x !== p))}
            />
            {purposeLabel(p)}
          </label>
        </li>
      ))}
    </ul>
  );
}

function PurposeSelect({
  id,
  label,
  value,
  purposes,
  edit,
  set,
}: {
  id: string;
  label: string;
  value: string;
  purposes: string[];
  edit: boolean;
  set: (p: string) => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select value={value} disabled={!edit} onValueChange={set}>
        <SelectTrigger id={id} className="w-full sm:w-56">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {purposes.map((p) => (
            <SelectItem key={p} value={p}>
              {purposeLabel(p)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}
