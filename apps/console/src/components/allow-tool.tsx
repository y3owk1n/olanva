import { useState, type ReactNode } from "react";
import { asksFor, type Permission } from "@olanva/plugin-kit/permissions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import type { Asked, Declared } from "@/lib/api";
import type { Opened } from "@/lib/plugin-file";

// D42: what a plugin asks to do, in words, each with a switch an admin turns on.

export const names = (list: readonly string[]) => new Intl.ListFormat("en").format(list);
export const titleOf = (modules: Declared[]) => names([...new Set(modules.map((m) => m.title))]);

const uniq = (list: string[]) => [...new Set(list)];
const outs = (m: Declared[]) => m.filter((x) => x.kind === "destination");
const ins = (m: Declared[]) => m.filter((x) => x.kind === "source");
const places = (ms: Declared[]) => [
  ...uniq(ms.flatMap((m) => m.hosts)),
  ...(ms.some((m) => m.hostSettings?.length) ? ["the address you give it"] : []),
];
const purposes = (ms: Declared[]) => uniq(ms.flatMap((m) => m.purposes));

function words(p: Permission, modules: Declared[]): { title: string; hint: string } {
  if (p === "send") {
    const to = places(outs(modules));
    const need = purposes(outs(modules));
    return {
      title: to.length ? `Send data to ${names(to)}` : "Get your events",
      hint: need.length
        ? `Only about visitors who allow ${names(need)}.`
        : "About every visitor, whatever they allowed.",
    };
  }
  if (p === "bring") {
    const from = places(ins(modules));
    if (ins(modules).every((m) => m.browser))
      return { title: "Bring data into Olanva", hint: "It adds what it sees happen on your sites." };
    return {
      title: "Bring data into Olanva",
      hint: from.length ? `It reads from ${names(from)}.` : "It adds what is sent to it.",
    };
  }
  if (p === "personal")
    return {
      title: "See personal details",
      hint: "Email, phone, name and address. Off, they are taken out of what it gets.",
    };
  return {
    title: "Run a script on your sites",
    hint: "This can't be sealed off. It can read everything on your pages, including what visitors type. Only for makers you trust.",
  };
}

// Whether this version asks for more of it than the one before did.
function wider(p: Permission, now: Declared[], before: Declared[]): boolean {
  if (!asksFor(before).includes(p)) return true;
  const more = (pick: (m: Declared[]) => Declared[]) =>
    places(pick(now)).some((x) => !places(pick(before)).includes(x));
  if (p === "send") return more(outs) || purposes(outs(before)).some((x) => !purposes(outs(now)).includes(x));
  return p === "bring" && more(ins);
}

const hostOf = (url: string | undefined) => (url ? new URL(url).hostname : undefined);

// fixed: without its switch, where turning it off would leave the tool nothing to do.
export function Permissions({
  asked,
  before,
  had,
  value,
  busy = false,
  fixed,
  onChange,
}: {
  asked: Asked;
  before?: Asked | undefined;
  had?: Permission[] | undefined;
  value: Permission[];
  busy?: boolean;
  fixed?: Permission | undefined;
  onChange: (p: Permission, on: boolean) => void;
}) {
  const updates = hostOf(asked.updates);
  return (
    <ul className="divide-y rounded-lg border bg-card" aria-label="What it may do">
      {asksFor(asked.modules).map((p) => {
        const { title, hint } = words(p, asked.modules);
        const isNew = before && wider(p, asked.modules, before.modules);
        return (
          <li key={p} className="flex items-start justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Label htmlFor={`may-${p}`} className="leading-snug">
                  {title}
                </Label>
                {isNew ? <Badge>New</Badge> : had?.includes(p) ? <Badge variant="secondary">Was on</Badge> : null}
              </div>
              <p id={`may-${p}-hint`} className="mt-1 text-sm text-muted-foreground">
                {hint}
              </p>
            </div>
            {p !== fixed && (
              <Switch
                id={`may-${p}`}
                aria-describedby={`may-${p}-hint`}
                className="mt-0.5"
                checked={value.includes(p)}
                disabled={busy}
                onCheckedChange={(on) => onChange(p, on)}
              />
            )}
          </li>
        );
      })}
      {updates && (
        <li className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
          Its updates come from {updates}. You are asked before each one.
          {before && hostOf(before.updates) !== updates && <Badge>New</Badge>}
        </li>
      )}
    </ul>
  );
}

// Asked for every version, whether it is added, updated or gone back to. Nothing starts on.
export function AllowTool({
  seen,
  heading,
  action,
  back,
  busy,
  wrong,
  onAllow,
}: {
  seen: Opened;
  heading?: string;
  action?: string;
  back?: ReactNode;
  busy: boolean;
  wrong?: string;
  onAllow: (allow: Permission[]) => void;
}) {
  const [on, setOn] = useState<Permission[]>([]);
  const { plugin, here, before, allowed, taken } = seen;
  const title = titleOf(plugin.manifest.modules);
  const problem = taken ?? wrong;
  const asks = asksFor(plugin.manifest.modules);
  // Bringing in what happens on the sites takes a script there (B341).
  const onPage = plugin.manifest.modules.every((m) => m.kind === "source" && m.browser);
  const useful = onPage ? on.includes("bring") && on.includes("script") : on.includes("send") || on.includes("bring");
  return (
    <>
      <DialogHeader>
        <DialogTitle>{heading ?? (here ? `Replace ${title}?` : `Add ${title}?`)}</DialogTitle>
        <DialogDescription>
          Version {plugin.version}
          {here ? `, in place of ${here}, as both are called ${plugin.package}` : ""}. Turn on what you allow
          {here ? ". You are asked again for each version." : "."}
        </DialogDescription>
      </DialogHeader>
      <Permissions
        asked={plugin.manifest}
        before={before}
        had={allowed}
        value={on}
        busy={busy}
        onChange={(p, yes) => setOn(yes ? [...on, p] : on.filter((x) => x !== p))}
      />
      <p className="text-sm text-muted-foreground">
        {plugin.kind === "tool"
          ? "There is no code in it. It can do nothing else."
          : "Its code runs sealed off on your server, and can do nothing else there. What it does with the data it gets is up to its maker."}
      </p>
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      {!useful && !taken && (
        <p className="text-sm font-medium">
          {onPage
            ? "Turn on both, or it has nothing to do."
            : asks.includes("send")
              ? asks.includes("bring")
                ? "Let it send data or bring some in, or it has nothing to do."
                : "Let it send data, or it has nothing to do."
              : "Let it bring data in, or it has nothing to do."}
        </p>
      )}
      <DialogFooter>
        {back}
        <Button disabled={busy || !!taken || !useful} onClick={() => onAllow(on)}>
          {busy && <Spinner />} {action ?? (here ? "Replace it" : "Add it")}
        </Button>
      </DialogFooter>
    </>
  );
}
