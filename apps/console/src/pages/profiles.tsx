import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, ChevronRight, Search, UserRound, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/app/shell";
import { ApiFailure, get, type Profile, type ProfileActivity, type RecentPerson } from "@/lib/api";
import { ago, count, eventLabel, when } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Failed, showError, useWorkspace } from "@/lib/workspace";

const ID_WORDS: Record<string, string> = { email: "Email", phone: "Phone", user_id: "User id", anonymous_id: "Visitor id" };
const ID_ORDER = ["email", "phone", "user_id"];
const CLICK_WORDS: Record<string, string> = {
  gclid: "Google Ads click",
  gbraid: "Google Ads click",
  wbraid: "Google Ads click",
  fbclid: "Meta click",
  fbc: "Meta click",
  ttclid: "TikTok click",
  msclkid: "Microsoft Ads click",
  li_fat_id: "LinkedIn click",
  ScCid: "Snapchat click",
  epik: "Pinterest click",
};
const ANON = "Anonymous visitor";
const money = new Intl.NumberFormat("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const words = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const shown = (v: unknown) => (v === null || v === undefined ? "none" : typeof v === "object" ? JSON.stringify(v) : String(v));
const initials = (name: string) =>
  name
    .replace(/@.*/, "")
    .split(/[\s._-]+/)
    .slice(0, 2)
    .map((x) => x[0]?.toUpperCase())
    .join("");

// What to look a person up by, read from what was typed. A plain id is tried as a user id, then as a visitor id.
function typesFor(q: string): string[] {
  if (q.includes("@")) return ["email", "user_id"];
  if (/^\+?[\d\s().-]{7,}$/.test(q)) return ["phone", "user_id"];
  return ["user_id", "anonymous_id"];
}

// A steady soft color per person, so a face is easy to spot again.
const hue = (name: string) => [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

export function Face({ name, className }: { name: string; className?: string }) {
  const h = hue(name);
  return (
    <Avatar className={cn("size-10", className)}>
      <AvatarFallback
        className={name === ANON ? "bg-muted text-muted-foreground" : "font-semibold"}
        style={name === ANON ? undefined : { backgroundColor: `oklch(0.92 0.045 ${h})`, color: `oklch(0.38 0.09 ${h})` }}
      >
        {name === ANON ? <UserRound className="size-[45%]" /> : initials(name)}
      </AvatarFallback>
    </Avatar>
  );
}

// B214: the people seen lately, and one box to find anyone.
export function Profiles() {
  const { path } = useWorkspace();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [missed, setMissed] = useState<string>();
  const [typed, setTyped] = useState("");
  const recent = useQuery({ queryKey: ["people", path], queryFn: () => get<{ people: RecentPerson[] }>(`${path}/profiles/recent`).then((r) => r.people) });

  // The recent people matching what is typed, as a first answer before Enter looks through everyone.
  const shown = (recent.data ?? []).filter((r) => !typed || [r.name, r.email, r.phone, r.userId].some((v) => v?.toLowerCase().includes(typed)));

  async function find(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const q = String(new FormData(e.currentTarget).get("q") ?? "").trim();
    if (!q) return;
    setBusy(true);
    setMissed(undefined);
    try {
      for (const type of typesFor(q)) {
        try {
          const r = await get<{ profile: Profile }>(`${path}/profiles?${type}=${encodeURIComponent(q)}`);
          return navigate(r.profile.id);
        } catch (err) {
          if (!(err instanceof ApiFailure && err.status === 404)) throw err;
        }
      }
      setMissed(q);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Profiles" lede="Each person behind your events, across every device and tool." />
      <form onSubmit={(e) => void find(e)} role="search" className="mb-3">
        <InputGroup className="bg-card">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            name="q"
            aria-label="Find a person"
            placeholder="Email, phone, user id or visitor id"
            onChange={(e) => {
              setMissed(undefined);
              setTyped(e.target.value.trim().toLowerCase());
            }}
          />
          {busy && (
            <InputGroupAddon align="inline-end">
              <Spinner />
            </InputGroupAddon>
          )}
        </InputGroup>
      </form>
      {missed && (
        <p role="status" className="mb-3 animate-in text-sm duration-200 fade-in">
          No one found for <span className="font-medium">{missed}</span>. A person shows up once an event carries one of their ids with the identity purpose granted.
        </p>
      )}
      <section aria-labelledby="seen" className="mt-8">
        <h2 id="seen" className="mb-3 text-xl font-semibold">
          Seen recently
        </h2>
        {recent.error ? (
          <Failed error={recent.error} retry={() => recent.refetch()} />
        ) : !recent.data ? (
          <div className="grid gap-px overflow-hidden rounded-xl border bg-card">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-4 p-4">
                <Skeleton className="size-10 rounded-full" />
                <div className="grid gap-2">
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="h-3 w-56" />
                </div>
              </div>
            ))}
          </div>
        ) : typed && shown.length === 0 ? (
          !missed && <p className="rounded-xl border bg-card px-4 py-6 text-center text-sm text-muted-foreground">
            No one recent matches. Press Enter to look through everyone.
          </p>
        ) : recent.data.length === 0 ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <UserRound />
              </EmptyMedia>
              <EmptyTitle>No one known yet</EmptyTitle>
              <EmptyDescription>People show up here once an event carries their email, phone or user id. Anyone can still be found by visitor id above.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ItemGroup aria-label="People" className="rounded-xl border bg-card">
            {shown.map((r, i) => {
              const name = r.name ?? r.email ?? r.phone ?? r.userId!;
              const also = [r.name && r.email, r.phone && r.phone !== name && r.phone].filter(Boolean).join(", ");
              return (
                <div role="listitem" key={r.id}>
                  {i > 0 && <ItemSeparator />}
                  <Item asChild className="rounded-none flex-nowrap">
                    <Link to={r.id}>
                      <ItemMedia>
                        <Face name={name} />
                      </ItemMedia>
                      <ItemContent className="min-w-0 gap-0.5">
                        <ItemTitle className="block w-full truncate text-base">{name}</ItemTitle>
                        <ItemDescription className="truncate">{also || (r.userId && r.userId !== name ? `User id ${r.userId}` : "No other details")}</ItemDescription>
                      </ItemContent>
                      <ItemActions className="gap-3">
                        <span className="text-sm text-muted-foreground tabular-nums" title={when(r.lastSeenAt)}>
                          {ago(r.lastSeenAt)}
                        </span>
                        <ChevronRight className="size-4 text-muted-foreground max-sm:hidden" />
                      </ItemActions>
                    </Link>
                  </Item>
                </div>
              );
            })}
          </ItemGroup>
        )}
      </section>
    </>
  );
}

// The name a marketer would call them by.
function nameOf(p: Profile): string {
  const t = (k: string) => (typeof p.traits[k]?.value === "string" ? (p.traits[k]!.value as string) : undefined);
  const full = t("name") ?? ([t("first_name") ?? t("firstName"), t("last_name") ?? t("lastName")].filter(Boolean).join(" ") || undefined);
  const id = (type: string) => p.identifiers.find((i) => i.type === type)?.value;
  return full ?? id("email") ?? id("phone") ?? id("user_id") ?? ANON;
}

export function ProfileView() {
  const { path } = useWorkspace();
  const { profileId = "" } = useParams();
  const q = useQuery({ queryKey: ["profile", path, profileId], queryFn: () => get<{ profile: Profile }>(`${path}/profiles/${profileId}`).then((r) => r.profile) });
  const a = useQuery({ queryKey: ["profile-activity", path, profileId], queryFn: () => get<ProfileActivity>(`${path}/profiles/${profileId}/activity`) });
  if (q.error instanceof ApiFailure && q.error.status === 404)
    return (
      <>
        <PageHeader title="Person not found" lede="They may have been erased, or the link is from another workspace." />
        <Link to=".." relative="path" className="underline underline-offset-4">
          Back to profiles
        </Link>
      </>
    );
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  const p = q.data;
  if (!p) return null;
  const name = nameOf(p);
  const email = p.identifiers.find((i) => i.type === "email")?.value;
  const named = p.identifiers.filter((i) => i.type !== "anonymous_id").sort((x, y) => ID_ORDER.indexOf(x.type) - ID_ORDER.indexOf(y.type));
  const visitors = p.identifiers.filter((i) => i.type === "anonymous_id");
  // Campaign traits show under Came from, and a trait that repeats an id is left to Known as.
  const ids = new Set(p.identifiers.map((i) => i.value));
  const traits = Object.entries(p.traits)
    .filter(([k, t]) => !/^(first|last)_utm_/.test(k) && !(typeof t.value === "string" && ids.has(t.value)))
    .sort(([x], [y]) => x.localeCompare(y));
  // B216: the first and latest campaign, read back from their traits.
  const touch = (prefix: string) => {
    const v = (k: string) => (p.traits[`${prefix}_utm_${k}`]?.value as string | undefined) ?? undefined;
    const source = v("source");
    return source || v("campaign") ? { source, medium: v("medium"), campaign: v("campaign"), at: p.traits[`${prefix}_utm_${source ? "source" : "campaign"}`]!.at } : undefined;
  };
  const first = touch("first");
  const last = touch("last");
  const consent = Object.entries(p.consent).sort(([x], [y]) => x.localeCompare(y));
  const clicks = Object.entries(p.clickIds);
  const lastSeen = a.data?.recent[0]?.receivedAt;
  const orders = a.data?.counts.find((c) => c.event === "Order Completed");
  const today = new Date().toISOString().slice(0, 10);

  return (
    <>
      <Link to=".." relative="path" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Profiles
      </Link>
      <PageHeader
        title={name}
        icon={<Face name={name} className="size-14 text-lg" />}
        meta={
          <>
            {email && email !== name && <span>{email}</span>}
            <span title={when(p.createdAt)}>First seen {ago(p.createdAt)}</span>
            {lastSeen && <span title={when(lastSeen)}>Last seen {ago(lastSeen)}</span>}
            {orders && orders.value > 0 && (
              <span className="font-medium text-foreground">
                Spent {money.format(orders.value)} over {orders.count === 1 ? "one order" : `${count(orders.count)} orders`}
              </span>
            )}
          </>
        }
      />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid min-w-0 content-start gap-8">
          <section aria-labelledby="did" className="min-w-0">
            <h2 id="did" className="mb-3 text-xl font-semibold">
              What they did
            </h2>
            {!a.data ? (
              <Skeleton className="h-32 rounded-xl" />
            ) : a.data.counts.length === 0 ? (
              <Empty className="border">
                <EmptyHeader>
                  <EmptyTitle>No tracked actions yet</EmptyTitle>
                  <EmptyDescription>Page views and identifies are in their recent events.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ItemGroup aria-label="Activity" className="rounded-xl border bg-card">
                {a.data.counts.map((c, i) => (
                  <div role="listitem" key={c.event}>
                    {i > 0 && <ItemSeparator />}
                    <Item size="sm" className="rounded-none">
                      <ItemContent className="min-w-0 gap-0.5">
                        <ItemTitle>{c.event}</ItemTitle>
                        <ItemDescription>Last {c.lastDay === today ? "today" : ago(c.lastDay)}</ItemDescription>
                      </ItemContent>
                      <ItemActions className="flex-col items-end gap-0 text-right">
                        <span className="font-medium tabular-nums">{c.count === 1 ? "Once" : `${count(c.count)} times`}</span>
                        {c.event === "Order Completed" && c.value > 0 && <span className="text-sm text-muted-foreground">{money.format(c.value)} spent</span>}
                      </ItemActions>
                    </Item>
                  </div>
                ))}
              </ItemGroup>
            )}
          </section>
          <section aria-labelledby="recent" className="min-w-0">
            <h2 id="recent" className="mb-3 text-xl font-semibold">
              Recent events
            </h2>
            {!a.data ? (
              <Skeleton className="h-48 rounded-xl" />
            ) : a.data.recent.length === 0 ? (
              <Empty className="border">
                <EmptyHeader>
                  <EmptyTitle>Nothing lately</EmptyTitle>
                  <EmptyDescription>Their older events are past the recent window.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="rounded-xl border bg-card">
                <Table aria-label="Recent events">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="pl-4">Event</TableHead>
                      <TableHead className="max-sm:hidden">Source</TableHead>
                      <TableHead className="pr-4 text-right">When</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {a.data.recent.map((e) => (
                      <TableRow key={`${e.eventId}-${e.source}`} className="relative">
                        <TableCell className="pl-4 font-medium">
                          <Link to={`../../events/${e.eventId}`} relative="path" className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-ring">
                            {eventLabel(e)}
                          </Link>
                        </TableCell>
                        <TableCell className="text-muted-foreground max-sm:hidden">{e.source}</TableCell>
                        <TableCell className="pr-4 text-right text-muted-foreground tabular-nums" title={when(e.receivedAt)}>
                          {ago(e.receivedAt)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {a.data.recent.length >= 25 && (
                  <div className="flex justify-center border-t p-2">
                    <Button asChild variant="ghost" size="sm">
                      <Link to={`../../events?profile=${profileId}`} relative="path">
                        See all their events
                      </Link>
                    </Button>
                  </div>
                )}
              </div>
            )}
          </section>
          {p.refused.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {p.refused.length === 1 ? "One link was" : `${p.refused.length} links were`} refused for this person, so a shared device did not join two people.
            </p>
          )}
        </div>
        <aside className="min-w-0 self-start divide-y rounded-xl border bg-card">
          <Side title="Known as">
            <dl className="grid gap-2 text-sm">
              {named.map((i) => (
                <div key={`${i.type}:${i.value}`} className="min-w-0">
                  <dt className="text-muted-foreground">{ID_WORDS[i.type] ?? words(i.type)}</dt>
                  <dd className="truncate" title={i.value}>
                    {i.value}
                  </dd>
                </div>
              ))}
              {visitors.length > 0 && (
                <div className="min-w-0">
                  <dt className="text-muted-foreground">Devices</dt>
                  <dd title={visitors.map((v) => v.value).join("\n")}>
                    {visitors.length === 1 ? "One browser" : `${visitors.length} browsers`}, last {ago(visitors.reduce((x, y) => (x > y.lastSeen ? x : y.lastSeen), visitors[0]!.lastSeen))}
                  </dd>
                </div>
              )}
            </dl>
          </Side>
          <Side title="Audiences">
            {a.data?.audiences.length ? (
              <div className="flex flex-wrap gap-1.5">
                {a.data.audiences.map((m) => (
                  <Badge key={m.audience} variant="secondary" title={`Joined ${when(m.joinedAt)}`} asChild>
                    <Link to="../../audiences" relative="path">
                      {m.name}
                    </Link>
                  </Badge>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{a.data ? "In no audience right now" : "Loading"}</p>
            )}
          </Side>
          {(clicks.length > 0 || first) && (
            <Side title="Came from">
              <dl className="grid gap-2 text-sm">
                {first && <Touch label="First visit" t={first} />}
                {last && last.at !== first?.at && <Touch label="Latest visit" t={last} />}
                {clicks.map(([type, k]) => (
                  <div key={type} className="min-w-0">
                    <dt className="text-muted-foreground">{CLICK_WORDS[type] ?? words(type)}</dt>
                    <dd title={k.value}>{ago(k.capturedAt)}</dd>
                  </div>
                ))}
              </dl>
            </Side>
          )}
          <Side title="Consent">
            {consent.length ? (
              <ul className="grid gap-2 text-sm">
                {consent.map(([purpose, c]) => (
                  <li key={purpose} className="flex items-start gap-2">
                    <span className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full text-white ${c.granted ? "bg-flow" : "bg-fault"}`}>
                      {c.granted ? <Check className="size-2.5" strokeWidth={3.5} /> : <X className="size-2.5" strokeWidth={3.5} />}
                    </span>
                    <span>
                      {words(purpose)} <span className="text-muted-foreground">{c.granted ? "granted" : "refused"} {ago(c.at)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No answer stored. Their site events carry the banner&apos;s answer as they happen.</p>
            )}
          </Side>
          <Side title="Traits">
            {traits.length ? (
              <dl className="grid gap-2 text-sm">
                {traits.map(([k, t]) => (
                  <div key={k} className="min-w-0">
                    <dt className="text-muted-foreground">{words(k)}</dt>
                    <dd className="break-words">{shown(t.value)}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-sm text-muted-foreground">None yet</p>
            )}
          </Side>
        </aside>
      </div>
    </>
  );
}

function Touch({ label, t }: { label: string; t: { source?: string | undefined; medium?: string | undefined; campaign?: string | undefined } }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>
        {[t.source, t.medium].filter(Boolean).join(", ") || "A campaign"}
        {t.campaign && <span className="block text-muted-foreground">Campaign {t.campaign}</span>}
      </dd>
    </div>
  );
}

function Side({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="px-5 py-4">
      <h2 className="mb-2 font-semibold">{title}</h2>
      {children}
    </section>
  );
}
