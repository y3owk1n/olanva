import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AtSign, Check, Globe, IdCard, Phone, Plus, UsersRound, X, type LucideIcon } from "lucide-react";
import { DEFAULT_IDENTITY } from "@olanva/consent";
import { PageHeader } from "@/app/shell";
import { called, PersonCard, useMatching, type Id, type Matched } from "@/components/people-match";
import { TraitPicker } from "@/components/trait-picker";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { get, type Config } from "@/lib/api";
import { count, plural, sourceName } from "@/lib/format";
import { traitName } from "@/lib/rule-words";
import { cn } from "@/lib/utils";
import { can, Failed, showError, useDraft, useWorkspace } from "@/lib/workspace";
import { Card } from "./performance";
import { useSources } from "./sources";

type Why = { kind: "email" | "phone" | "id" | "name" | "browser"; value: string };
type Alike = { why: Why; a: Matched; b: Matched };
export type Matching = {
  known: number;
  visitors: number;
  emails: number;
  phones: number;
  accounts: number;
  browsers: number;
  several: number;
  apart: number;
  currency: string | null;
  more: number;
  alike: Alike[];
};
export function useMatchingPage() {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["matching", path],
    queryFn: () => get<Matching>(`${path}/matching`),
    staleTime: 60_000,
  });
}

const WHY: Record<Why["kind"], (v: string) => string> = {
  email: (v) => `Both used ${v}`,
  phone: (v) => `Both used ${v}`,
  id: (v) => `Both had the account ${v}`,
  name: () => "The same name",
  browser: () => "Used the same browser",
};

// B280, B281: how what people leave behind becomes one person each, and a marketer's say in it.
export function MatchingPage() {
  const { ws } = useWorkspace();
  const q = useMatchingPage();
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  const m = q.data;
  const edit = can(ws, "edit");
  return (
    <>
      <PageHeader title="Matching" lede="How visits, emails and accounts become one person." />
      {!m ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="grid gap-6">
          <Becoming m={m} />
          <Card
            title="Could be the same person"
            lede="Olanva joins people only when it's sure. These it leaves to you."
          >
            {m.alike.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <UsersRound />
                  </EmptyMedia>
                  <EmptyTitle>No one is here twice</EmptyTitle>
                  <EmptyDescription>Two entries that share an email, a phone or a name show up here.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ul aria-label="Could be the same person" className="grid gap-8">
                {m.alike.map((p) => (
                  <Two key={`${p.a.id} ${p.b.id}`} p={p} currency={m.currency} edit={edit} />
                ))}
              </ul>
            )}
            {m.more > 0 && (
              <p className="mt-6 text-sm text-muted-foreground">And {count(m.more)} more, once these are done.</p>
            )}
          </Card>
          <Rules edit={edit} />
        </div>
      )}
    </>
  );
}

const LEFT: { key: "emails" | "phones" | "accounts" | "browsers"; one: string; icon: LucideIcon }[] = [
  { key: "emails", one: "email", icon: AtSign },
  { key: "phones", one: "phone", icon: Phone },
  { key: "accounts", one: "account", icon: IdCard },
  { key: "browsers", one: "browser", icon: Globe },
];
const ROW = 60;

// Everything people were known by, flowing into the people they are.
function Becoming({ m }: { m: Matching }) {
  const from = LEFT.map((l) => ({ ...l, n: m[l.key] })).filter((l) => l.n > 0);
  const all = from.reduce((n, l) => n + l.n, 0);
  const height = from.length * ROW;
  const thick = (n: number) => Math.max(3, (n / all) * height * 0.62);
  const node = from.reduce((h, l) => h + thick(l.n), 0);
  let at = (height - node) / 2;
  const ribbons = from.map((l, i) => {
    const h = thick(l.n);
    const y1 = i * ROW + ROW / 2 - h / 2;
    const y2 = at;
    at += h;
    return `M0 ${y1}C50 ${y1} 50 ${y2} 100 ${y2}V${y2 + h}C50 ${y2 + h} 50 ${y1 + h} 0 ${y1 + h}Z`;
  });
  if (!all)
    return (
      <Card title="No one known yet">
        <p className="text-muted-foreground">People show up once they leave an email or a phone, or sign in.</p>
      </Card>
    );
  return (
    <section aria-label="How people are matched" className="rounded-xl border bg-card p-5 md:p-6">
      <div className="grid items-center gap-x-4 gap-y-6 sm:grid-cols-[auto_minmax(4rem,1fr)_auto]">
        <ul className="grid" style={{ gridAutoRows: ROW }}>
          {from.map((l) => (
            <li key={l.key} className="flex items-center gap-3">
              <span className="grid size-9 place-items-center rounded-full bg-secondary text-muted-foreground">
                <l.icon className="size-4" aria-hidden />
              </span>
              <span>
                <span className="block leading-tight font-semibold">{count(l.n)}</span>
                <span className="block text-sm text-muted-foreground">{l.n === 1 ? l.one : `${l.one}s`}</span>
              </span>
            </li>
          ))}
        </ul>
        <svg
          aria-hidden
          viewBox={`0 0 100 ${height}`}
          preserveAspectRatio="none"
          className="h-full w-full max-sm:hidden"
          style={{ height }}
        >
          {ribbons.map((d) => (
            <path key={d} d={d} className="fill-flow opacity-25" />
          ))}
        </svg>
        <div className="flex items-center gap-5">
          <span aria-hidden className="w-3 rounded-sm bg-flow max-sm:hidden" style={{ height: node }} />
          <div>
            <p className="font-display text-5xl leading-none font-semibold">{count(m.known)}</p>
            <p className="mt-2 text-lg leading-snug">{m.known === 1 ? "person you know" : "people you know"}</p>
          </div>
        </div>
      </div>
      <p className="mt-6 border-t pt-4 text-muted-foreground">
        {m.several > 0 && <>{plural(m.several, "person was", "people were")} recognised on more than one browser. </>}
        {m.visitors > 0 && (
          <>
            {plural(m.visitors, "visitor hasn't", "visitors haven't")} said who they are yet. The day one does, their
            earlier visits count as theirs.
          </>
        )}
      </p>
    </section>
  );
}

// Two entries and the reason they look like one. Joined, they slide together.
function Two({ p, currency, edit }: { p: Alike; currency: string | null; edit: boolean }) {
  const act = useMatching();
  const [state, setState] = useState<"asked" | "joined" | "apart">("asked");
  const [moved, setMoved] = useState<{ id: string; ids: Id[] }>();
  const [busy, setBusy] = useState(false);
  const run = async (what: () => Promise<void>) => {
    setBusy(true);
    try {
      await what();
    } catch (e) {
      showError(e);
    } finally {
      setBusy(false);
    }
  };
  // The list stays as it is until the page is opened again, so nothing jumps under the pointer.
  return (
    <li className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="font-medium" aria-live="polite">
          {state === "joined"
            ? `${called(p.a)} is one person now`
            : state === "apart"
              ? "Kept as two people"
              : WHY[p.why.kind](p.why.value)}
        </p>
        {state === "asked" && edit && (
          <span className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const r = await act.join(p.a.id, p.b.id);
                  setMoved({ id: r.id, ids: r.moved });
                  setState("joined");
                })
              }
            >
              <Check /> Same person
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void run(() => act.apart(p.a.id, p.b.id).then(() => setState("apart")))}
            >
              <X /> Different people
            </Button>
          </span>
        )}
        {state === "joined" && moved && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void run(() => act.split(moved.id, moved.ids).then(() => setState("apart")))}
          >
            Undo
          </Button>
        )}
      </div>
      <div
        className={cn("grid gap-3 transition-opacity duration-200 sm:grid-cols-2", state === "apart" && "opacity-55")}
      >
        <PersonCard
          p={p.a}
          currency={currency}
          link={state !== "joined"}
          className={cn(
            "transition-transform duration-300 ease-out",
            state === "joined" && "sm:translate-x-1.5 sm:rounded-r-none sm:border-r-0",
          )}
        />
        <PersonCard
          p={p.b}
          currency={currency}
          link={state !== "joined"}
          className={cn(
            "transition-transform duration-300 ease-out",
            state === "joined" && "sm:-translate-x-1.5 sm:rounded-l-none sm:border-l-0",
          )}
        />
      </div>
    </li>
  );
}

type Identity = { limits?: Record<string, number>; blocklist?: string[]; traits?: Record<string, string[]> };
const USUAL = 5;
const HOW_MANY = [1, 2, USUAL, 10];

// B281: what joins people by itself, in the draft as every other setting is.
function Rules({ edit }: { edit: boolean }) {
  const draft = useDraft();
  const sources = useSources().data ?? [];
  const [never, setNever] = useState("");
  const [detail, setDetail] = useState("");
  if (!draft.data) return null;
  const now = (draft.data.config.identity ?? {}) as Identity;
  const change = (fn: (i: Required<Identity>) => void) =>
    draft.save.mutate((c: Config) => {
      const i = structuredClone({
        ...DEFAULT_IDENTITY,
        limits: {},
        blocklist: [],
        traits: {},
        ...(c.identity as object | undefined),
      }) as Required<Identity>;
      fn(i);
      c.identity = i;
      return c;
    });
  const emails = now.limits?.["email"] ?? USUAL;
  const blocked = now.blocklist ?? [];
  const believed = Object.entries(now.traits ?? {});
  const add = () => {
    const v = never.trim().toLowerCase();
    if (v && !blocked.includes(v)) change((i) => void i.blocklist.push(v));
    setNever("");
  };
  return (
    <Card
      title="What joins people by itself"
      lede="From the next event on, once published. People joined before stay as they are."
    >
      <div className="grid max-w-2xl gap-8">
        <Field>
          <FieldLabel htmlFor="emails-each">Emails one person can have</FieldLabel>
          <Select
            value={String(emails)}
            disabled={!edit}
            onValueChange={(v) =>
              change((i) =>
                Number(v) === USUAL ? void delete i.limits["email"] : void (i.limits["email"] = Number(v)),
              )
            }
          >
            <SelectTrigger id="emails-each" className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[...new Set([...HOW_MANY, emails])]
                .sort((a, b) => a - b)
                .map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n === 1 ? "Only one" : `Up to ${n}`}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          <FieldDescription>
            Two emails on one browser are usually one person. If customers share a tablet in your shop, pick only one.
          </FieldDescription>
        </Field>

        <Field>
          <FieldLabel htmlFor="never-join">Never join people by</FieldLabel>
          {blocked.length > 0 && (
            <ul aria-label="Never join people by" className="flex flex-wrap gap-2">
              {blocked.map((v) => (
                <li key={v} className="flex items-center gap-1 rounded-full bg-secondary py-1 pr-1 pl-3 text-sm">
                  {v}
                  {edit && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-6 rounded-full"
                      aria-label={`Remove ${v}`}
                      onClick={() => change((i) => void (i.blocklist = i.blocklist.filter((x) => x !== v)))}
                    >
                      <X className="size-3.5" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {edit && (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                add();
              }}
            >
              <Input
                id="never-join"
                value={never}
                onChange={(e) => setNever(e.target.value)}
                placeholder="info@yourshop.com"
                className="max-w-xs"
              />
              <Button type="submit" variant="outline" disabled={!never.trim()}>
                <Plus /> Add
              </Button>
            </form>
          )}
          <FieldDescription>
            An email or phone many people share, such as the one your staff type in at the till.
          </FieldDescription>
        </Field>

        <Field>
          <FieldLabel>When two sources disagree</FieldLabel>
          <FieldDescription>
            The latest answer wins. For a detail one of them knows best, say which to believe.
          </FieldDescription>
          {believed.length > 0 && (
            <ul aria-label="Which source to believe" className="divide-y rounded-lg border">
              {believed.map(([t, order]) => (
                <li key={t} className="flex items-center gap-3 px-4 py-2.5">
                  <span className="min-w-0 flex-1">
                    For <span className="font-medium">{traitName(t)}</span>, believe{" "}
                    <span className="font-medium">{order.map(sourceName).join(", then ")}</span>
                  </span>
                  {edit && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove ${traitName(t)}`}
                      onClick={() => change((i) => void delete i.traits[t])}
                    >
                      <X />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {edit && (
            <div className="flex flex-wrap gap-2">
              <TraitPicker value={detail} onChange={setDetail} label="Detail" className="w-56" />
              <Select
                value=""
                disabled={!detail}
                onValueChange={(s) => {
                  change((i) => void (i.traits[detail] = [s]));
                  setDetail("");
                }}
              >
                <SelectTrigger aria-label="Source to believe" className="w-56">
                  <SelectValue placeholder="Believe" />
                </SelectTrigger>
                <SelectContent>
                  {sources.map((s) => (
                    <SelectItem key={s.id} value={s.name}>
                      {sourceName(s.name)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </Field>
      </div>
    </Card>
  );
}
