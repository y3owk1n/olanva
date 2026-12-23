import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Face } from "@/components/face";
import { call, get, type RecentPerson } from "@/lib/api";
import { ago, eventLabel, plural, sourceName, when } from "@/lib/format";
import { money } from "@/lib/insights";
import { cn } from "@/lib/utils";
import { showError, useWorkspace } from "@/lib/workspace";

export type Id = { type: string; value: string };
export type Matched = {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  userId: string | null;
  emails: string[];
  browsers: number;
  spent: number;
  orders: number;
  lastSeenAt: string | null;
};
type Pair = { currency: string | null; a?: Matched; b?: Matched };
export type Tie = Id & {
  at: string;
  by: { eventId: string; type: string; name: string | null; source: string } | null;
};

export const called = (p: Pick<Matched, "name" | "email" | "phone" | "userId">) =>
  p.name ?? p.email ?? p.phone ?? p.userId ?? "Someone";
const KIND: Record<string, string> = { email: "Email", phone: "Phone", user_id: "Account", anonymous_id: "Browser" };
export const idKind = (type: string) => KIND[type] ?? type.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

// Joins, tells apart and splits, each with everything that shows people read again.
export function useMatching() {
  const { path } = useWorkspace();
  const client = useQueryClient();
  const fresh = () =>
    Promise.all(
      ["people", "profile", "profile-activity", "ties", "matching", "story"].map((k) =>
        client.invalidateQueries({ queryKey: [k] }),
      ),
    );
  return {
    fresh,
    join: (a: string, b: string) => call<{ id: string; moved: Id[] }>("POST", `${path}/matching/join`, { a, b }),
    apart: (a: string, b: string) => call<void>("POST", `${path}/matching/apart`, { a, b }),
    split: (id: string, identifiers: Id[]) =>
      call<{ id: string; other: string; events: number; orders: number }>("POST", `${path}/profiles/${id}/split`, {
        identifiers,
      }),
  };
}

// One of two people side by side: who they are, then what tells them apart.
export function PersonCard({
  p,
  currency,
  link = false,
  className,
}: {
  p: Matched;
  currency: string | null;
  link?: boolean;
  className?: string;
}) {
  const name = called(p);
  const known = [...p.emails, p.phone, p.userId && `Account ${p.userId}`].filter((x): x is string => !!x && x !== name);
  return (
    <div className={cn("flex min-w-0 items-start gap-3 rounded-lg border bg-card p-4", className)}>
      <Face name={name} />
      <div className="min-w-0 flex-1">
        {link ? (
          <Link
            to={`../profiles/${p.id}`}
            relative="path"
            className="block truncate font-semibold underline-offset-4 hover:underline"
          >
            {name}
          </Link>
        ) : (
          <p className="truncate font-semibold">{name}</p>
        )}
        {known.slice(0, 3).map((k) => (
          <p key={k} className="truncate text-sm text-muted-foreground" title={k}>
            {k}
          </p>
        ))}
        <p className="mt-1.5 text-sm">
          {p.orders ? `${money(p.spent, currency)} from ${plural(p.orders, "order")}` : "Nothing bought"}
          {p.lastSeenAt && <span className="text-muted-foreground">, seen {ago(p.lastSeenAt)}</span>}
        </p>
      </div>
    </div>
  );
}

// B279: one customer who shows up twice, joined by hand.
export function JoinDialog({
  id,
  name,
  open,
  onOpenChange,
}: {
  id: string;
  name: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const { path } = useWorkspace();
  const navigate = useNavigate();
  const act = useMatching();
  const [typed, setTyped] = useState("");
  const [other, setOther] = useState<string>();
  const [busy, setBusy] = useState(false);
  const found = useQuery({
    queryKey: ["people", path, "join", typed],
    queryFn: () =>
      get<{ people: RecentPerson[] }>(`${path}/profiles/recent?${new URLSearchParams({ q: typed })}`).then((r) =>
        r.people.filter((p) => p.id !== id).slice(0, 6),
      ),
    enabled: open && typed.trim().length > 1,
    placeholderData: keepPreviousData,
  });
  const pair = useQuery({
    queryKey: ["people", path, "pair", id, other],
    queryFn: () => get<Pair>(`${path}/matching/pair?${new URLSearchParams({ a: id, b: other! })}`),
    enabled: open && !!other,
  });
  const close = (o: boolean) => {
    onOpenChange(o);
    if (!o) (setTyped(""), setOther(undefined));
  };
  async function join() {
    setBusy(true);
    try {
      const r = await act.join(id, other!);
      close(false);
      await act.fresh();
      if (r.id !== id) void navigate(`../${r.id}`, { relative: "path", replace: true });
      toast("Joined into one person", {
        action: {
          label: "Undo",
          onClick: () =>
            void act
              .split(r.id, r.moved)
              .then(act.fresh)
              .then(() => toast("Two people again"))
              .catch(showError),
        },
      });
    } catch (e) {
      showError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{other ? "Is this one person?" : `Who else is ${name}?`}</DialogTitle>
          <DialogDescription>
            {other
              ? "Their visits, orders and details come together. You can take them apart again."
              : "Find their other entry, such as a second account or a work email."}
          </DialogDescription>
        </DialogHeader>
        {other ? (
          <>
            {pair.data?.a && pair.data.b ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <PersonCard p={pair.data.a} currency={pair.data.currency} />
                <PersonCard p={pair.data.b} currency={pair.data.currency} />
              </div>
            ) : (
              <Skeleton className="h-32 rounded-lg" />
            )}
            <DialogFooter className="sm:justify-between">
              <Button variant="ghost" onClick={() => setOther(undefined)}>
                <ArrowLeft /> Someone else
              </Button>
              <Button onClick={() => void join()} disabled={busy || !pair.data?.b}>
                Join them
              </Button>
            </DialogFooter>
          </>
        ) : (
          <div className="grid min-h-64 content-start gap-3">
            <InputGroup>
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                autoFocus
                aria-label="Find their other entry"
                placeholder="Name, email or phone"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
            </InputGroup>
            <ul aria-label="Found" className="grid gap-1">
              {(typed.trim().length > 1 ? (found.data ?? []) : []).map((p) => {
                const n = called(p);
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => setOther(p.id)}
                      className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                      <Face name={n} className="size-8 text-xs" />
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{n}</span>
                        {p.email !== n && p.email && (
                          <span className="block truncate text-sm text-muted-foreground">{p.email}</span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {found.data?.length === 0 && typed.trim().length > 1 && (
              <p className="px-2 text-sm text-muted-foreground">No one else by that.</p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// Why an email, an account or a browser is theirs (B278).
export const tieWords = (t: Tie) =>
  t.by
    ? `${eventLabel({ type: t.by.type, name: t.by.name })} ${ago(t.at)}, from ${sourceName(t.by.source)}`
    : `Since ${when(t.at)}`;

// B279: two people who were taken for one, such as on a shop's own tablet.
export function SplitDialog({
  id,
  name,
  ties,
  open,
  onOpenChange,
}: {
  id: string;
  name: string;
  ties: Tie[];
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const { path } = useWorkspace();
  const navigate = useNavigate();
  const act = useMatching();
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const key = (t: Id) => `${t.type} ${t.value}`;
  const theirs = ties.filter((t) => picked.includes(key(t))).map(({ type, value }) => ({ type, value }));
  const some = theirs.length > 0 && theirs.length < ties.length;
  const takes = useQuery({
    queryKey: ["people", path, "split", id, picked],
    queryFn: () =>
      call<{ events: number; orders: number }>("POST", `${path}/profiles/${id}/split`, {
        identifiers: theirs,
        dry: true,
      }),
    enabled: open && some,
    placeholderData: keepPreviousData,
  });
  const close = (o: boolean) => {
    onOpenChange(o);
    if (!o) setPicked([]);
  };
  async function split() {
    setBusy(true);
    try {
      const r = await act.split(id, theirs);
      close(false);
      await act.fresh();
      toast("They're two people now", {
        action: { label: "See the other", onClick: () => void navigate(`../${r.other}`, { relative: "path" }) },
      });
    } catch (e) {
      showError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Someone else in here?</DialogTitle>
          <DialogDescription>
            Tick what isn&apos;t {name}&apos;s. It becomes its own person, with the visits and orders that go with it.
          </DialogDescription>
        </DialogHeader>
        <ul aria-label="Known as" className="max-h-[50dvh] divide-y overflow-y-auto rounded-lg border">
          {ties.map((t) => (
            <li key={key(t)}>
              <label className="flex cursor-pointer items-start gap-3 px-4 py-3 transition-colors duration-150 hover:bg-accent/50 has-checked:bg-accent">
                <Checkbox
                  className="mt-1"
                  checked={picked.includes(key(t))}
                  onCheckedChange={(on) => setPicked((p) => (on ? [...p, key(t)] : p.filter((x) => x !== key(t))))}
                />
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {t.type === "anonymous_id" ? "A browser" : t.type === "user_id" ? `Account ${t.value}` : t.value}
                  </span>
                  <span className="block text-sm text-muted-foreground">{tieWords(t)}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <p aria-live="polite" className="min-h-10 text-sm text-muted-foreground">
          {theirs.length === ties.length
            ? "Leave something that is theirs."
            : some && takes.data
              ? `Takes ${plural(takes.data.events, "event")}${takes.data.orders ? ` and ${plural(takes.data.orders, "order")}` : ""} along. Tools that already know them as one don't change.`
              : "Each event goes with the email or account it came with."}
        </p>
        <DialogFooter>
          <Button onClick={() => void split()} disabled={!some || busy}>
            Make them two people
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
