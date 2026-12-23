import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, Merge, Search, Split, UserRound, UsersRound, X } from "lucide-react";
import { ANON, Face } from "@/components/face";
import { Badge } from "@/components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/app/shell";
import { idKind, JoinDialog, SplitDialog, tieWords, type Tie } from "@/components/people-match";
import { Story } from "@/components/story";
import { Button } from "@/components/ui/button";
import { ApiFailure, get, type Profile, type ProfileActivity, type RecentPerson } from "@/lib/api";
import { ago, count, plural, when } from "@/lib/format";
import { channelOf } from "@olanva/insights/channels";
import { did, money } from "@/lib/insights";
import { cn } from "@/lib/utils";
import { can, Failed, showError, useWorkspace } from "@/lib/workspace";
import { useMatchingPage } from "./matching";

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
  ctwa_clid: "WhatsApp ad click",
  oppref: "ChatGPT click",
  epik: "Pinterest click",
  rdt_cid: "Reddit click",
};
const words = (k: string) =>
  k
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .replace(/^./, (c) => c.toUpperCase());
const shown = (v: unknown) =>
  v === null || v === undefined
    ? "none"
    : typeof v === "boolean"
      ? v
        ? "Yes"
        : "No"
      : typeof v === "object"
        ? JSON.stringify(v)
        : String(v);
// What to look a person up by, read from what was typed. A plain id is tried as a user id, then as a visitor id.
function typesFor(q: string): string[] {
  if (q.includes("@")) return ["email", "user_id"];
  if (/^\+?[\d\s().-]{7,}$/.test(q)) return ["phone", "user_id"];
  return ["user_id", "anonymous_id"];
}

const SHOW = { seen: "Seen lately", spent: "Spent the most", new: "New this week" } as const;
type Show = keyof typeof SHOW;
const NONE_YET: Record<Show, [title: string, text: string]> = {
  seen: [
    "No one known yet",
    "People show up here once an event carries their email, phone or user id. Anyone can still be found by visitor id above.",
  ],
  spent: ["No one has bought yet", "Your best customers show up here with their first order."],
  new: ["No one new this week", "People show up here the first time they leave an email or sign in."],
};
const nameOfRow = (r: RecentPerson) => r.name ?? r.email ?? r.phone ?? r.userId ?? ANON;
const lastDid = (r: RecentPerson) =>
  !r.did ? "" : r.did.type === "page" ? "Visited" : did(r.did.name ?? "Did something");

// Likely duplicates, said once where people are looked at (B280).
function Twice() {
  const n = useMatchingPage().data?.alike.length ?? 0;
  if (!n) return null;
  return (
    <div className="mb-5 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border bg-card px-5 py-4">
      <UsersRound className="size-5 shrink-0 text-muted-foreground" aria-hidden />
      <p className="min-w-0 flex-1 basis-64">
        <span className="font-semibold">
          {n === 20 ? "20 or more people" : plural(n, "person", "people")} may be here twice.
        </span>{" "}
        Join them, and each counts once in your numbers and audiences.
      </p>
      <Button asChild variant="outline">
        <Link to="../matching" relative="path">
          Take a look
        </Link>
      </Button>
    </div>
  );
}

// B214, B273: who they are at a glance, and one box to find anyone.
export function Profiles() {
  const { path } = useWorkspace();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const show = (params.get("show") ?? "seen") as Show;
  const q = params.get("q") ?? "";
  const [busy, setBusy] = useState(false);
  const people = useQuery({
    queryKey: ["people", path, show, q],
    queryFn: () =>
      get<{ currency: string | null; people: RecentPerson[] }>(
        `${path}/profiles/recent?${new URLSearchParams(q ? { q } : { show })}`,
      ),
    placeholderData: keepPreviousData,
  });
  const list = people.data?.people;
  const most = Math.max(1, ...(list?.map((r) => r.spent) ?? []));

  // An email, a phone or an id is one person, and opens them. A part of a name or an email is a list.
  async function find(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const typed = String(new FormData(e.currentTarget).get("q") ?? "").trim();
    if (!typed) return setParams({});
    setBusy(true);
    try {
      for (const type of typesFor(typed)) {
        try {
          const r = await get<{ profile: Profile }>(`${path}/profiles?${type}=${encodeURIComponent(typed)}`);
          return navigate(r.profile.id);
        } catch (err) {
          if (!(err instanceof ApiFailure && (err.status === 404 || err.status === 400))) throw err;
        }
      }
      setParams({ q: typed });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="People"
        lede="Everyone who left an email or signed in, as one person across every device and tool."
      />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <form key={q} onSubmit={(e) => void find(e)} role="search" className="min-w-0 flex-1 basis-72">
          <InputGroup className="bg-card">
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              name="q"
              aria-label="Find a person"
              placeholder="Name, email, phone or id"
              defaultValue={q}
            />
            {(busy || q) && (
              <InputGroupAddon align="inline-end">
                {busy ? (
                  <Spinner />
                ) : (
                  <InputGroupButton size="icon-xs" aria-label="Clear the search" onClick={() => setParams({})}>
                    <X />
                  </InputGroupButton>
                )}
              </InputGroupAddon>
            )}
          </InputGroup>
        </form>
        {!q && (
          <Tabs value={show} onValueChange={(v) => setParams(v === "seen" ? {} : { show: v })}>
            <TabsList aria-label="Who to show">
              {Object.entries(SHOW).map(([k, label]) => (
                <TabsTrigger key={k} value={k}>
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        )}
      </div>
      {!q && <Twice />}
      {people.error ? (
        <Failed error={people.error} retry={() => people.refetch()} />
      ) : !list ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : list.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <UserRound />
            </EmptyMedia>
            <EmptyTitle role={q ? "status" : undefined}>{q ? `No one found for ${q}` : NONE_YET[show][0]}</EmptyTitle>
            <EmptyDescription>
              {q
                ? "Someone shows up here once they leave an email, a phone or sign in, and allow your site to remember them."
                : NONE_YET[show][1]}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          {q && (
            <p role="status" className="mb-3 text-sm text-muted-foreground">
              {list.length === 50 ? "The first 50 people" : plural(list.length, "person", "people")} matching{" "}
              <span className="font-medium text-foreground">{q}</span>
            </p>
          )}
          <ul
            aria-label="People"
            className={cn(
              "divide-y rounded-xl border bg-card transition-opacity duration-200",
              people.isPlaceholderData && "opacity-60",
            )}
          >
            {list.map((r) => {
              const name = nameOfRow(r);
              const also = r.name ? (r.email ?? r.phone) : r.phone !== name ? r.phone : null;
              return (
                <li
                  key={r.id}
                  className="relative grid grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-x-4 px-5 py-3 transition-colors duration-150 hover:bg-accent/40 md:grid-cols-[2.5rem_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_8rem]"
                >
                  <Face name={name} />
                  <div className="min-w-0">
                    <Link
                      to={r.id}
                      className="block truncate font-medium outline-none after:absolute after:inset-0 focus-visible:after:rounded-lg focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
                    >
                      {name}
                    </Link>
                    {also && <p className="truncate text-sm text-muted-foreground">{also}</p>}
                  </div>
                  <div className="min-w-0 max-md:hidden">
                    <p className="truncate">{lastDid(r)}</p>
                    {r.lastSeenAt && (
                      <p className="text-sm text-muted-foreground" title={when(r.lastSeenAt)}>
                        {ago(r.lastSeenAt)}
                      </p>
                    )}
                  </div>
                  <div className="min-w-0 max-md:hidden">
                    {r.came && (
                      <>
                        <p className="text-sm text-muted-foreground">First came by</p>
                        <p className="truncate" title={r.came.campaign ?? undefined}>
                          {r.came.channel}
                          {r.came.campaign && <span className="text-muted-foreground">, {r.came.campaign}</span>}
                        </p>
                      </>
                    )}
                  </div>
                  <div className="text-right">
                    {r.orders > 0 && (
                      <>
                        <p className="font-semibold">{money(r.spent, people.data!.currency)}</p>
                        {show === "spent" && !q ? (
                          <span
                            aria-hidden
                            className="mt-1.5 ml-auto block h-1.5 rounded-full bg-flow transition-[width] duration-500 ease-out"
                            style={{ width: `${Math.max(4, (r.spent / most) * 100)}%` }}
                          />
                        ) : (
                          <p className="text-sm text-muted-foreground">{plural(r.orders, "order")}</p>
                        )}
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}

// The name a marketer would call them by.
function nameOf(p: Profile): string {
  const t = (k: string) => (typeof p.traits[k]?.value === "string" ? (p.traits[k]!.value as string) : undefined);
  const full =
    t("name") ??
    ([t("first_name") ?? t("firstName"), t("last_name") ?? t("lastName")].filter(Boolean).join(" ") || undefined);
  const id = (type: string) => p.identifiers.find((i) => i.type === type)?.value;
  return full ?? id("email") ?? id("phone") ?? id("user_id") ?? ANON;
}

export function ProfileView() {
  const { ws, path } = useWorkspace();
  const { profileId = "" } = useParams();
  const [asking, setAsking] = useState<"join" | "split">();
  const ties =
    useQuery({
      queryKey: ["ties", path, profileId],
      queryFn: () => get<{ ties: Tie[] }>(`${path}/profiles/${profileId}/ties`).then((r) => r.ties),
    }).data ?? [];
  const q = useQuery({
    queryKey: ["profile", path, profileId],
    queryFn: () => get<{ profile: Profile }>(`${path}/profiles/${profileId}`).then((r) => r.profile),
  });
  const a = useQuery({
    queryKey: ["profile-activity", path, profileId],
    queryFn: () => get<ProfileActivity>(`${path}/profiles/${profileId}/activity`),
  });
  if (q.error instanceof ApiFailure && q.error.status === 404)
    return (
      <>
        <PageHeader title="Person not found" lede="They may have been erased, or the link is from another workspace." />
        <Link to=".." relative="path" className="underline underline-offset-4">
          Back to people
        </Link>
      </>
    );
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  const p = q.data;
  if (!p) return null;
  const name = nameOf(p);
  const email = p.identifiers.find((i) => i.type === "email")?.value;
  const named = p.identifiers
    .filter((i) => i.type !== "anonymous_id")
    .sort((x, y) => ID_ORDER.indexOf(x.type) - ID_ORDER.indexOf(y.type));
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
    return source || v("campaign")
      ? {
          source,
          medium: v("medium"),
          campaign: v("campaign"),
          at: p.traits[`${prefix}_utm_${source ? "source" : "campaign"}`]!.at,
        }
      : undefined;
  };
  const first = touch("first");
  const last = touch("last");
  const consent = Object.entries(p.consent).sort(([x], [y]) => x.localeCompare(y));
  const clicks = Object.entries(p.clickIds);
  const lastSeen = a.data?.recent[0]?.receivedAt;
  const of = (event: string) => a.data?.counts.find((c) => c.event === event);

  return (
    <>
      <Link
        to=".."
        relative="path"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> People
      </Link>
      <PageHeader
        title={name}
        icon={<Face name={name} className="size-14 text-lg" />}
        meta={
          <>
            {email && email !== name && <span>{email}</span>}
            <span title={when(p.createdAt)}>First seen {ago(p.createdAt)}</span>
            {lastSeen && <span title={when(lastSeen)}>Last seen {ago(lastSeen)}</span>}
          </>
        }
      />
      {a.data && (
        <Worth
          currency={a.data.currency}
          bought={of("Order Completed")}
          back={of("Order Refunded")}
          won={of("Deal Won")}
          came={first}
        />
      )}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid min-w-0 content-start gap-8">
          <Story profileId={profileId} />
          {p.refused.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {p.refused.length === 1 ? "One link was" : `${p.refused.length} links were`} refused for this person, so a
              shared device did not join two people.
            </p>
          )}
        </div>
        <aside className="min-w-0 self-start divide-y rounded-xl border bg-card">
          <Side title="Known as">
            <dl className="grid gap-2 text-sm">
              {named.map((i) => (
                <div key={`${i.type}:${i.value}`} className="min-w-0">
                  <dt className="text-muted-foreground">{idKind(i.type)}</dt>
                  <dd className="truncate" title={i.value}>
                    {i.value}
                  </dd>
                  <Tied t={ties.find((t) => t.type === i.type && t.value === i.value)} />
                </div>
              ))}
              {visitors.length > 0 && (
                <div className="min-w-0">
                  <dt className="text-muted-foreground">Devices</dt>
                  <dd title={visitors.map((v) => v.value).join("\n")}>
                    {visitors.length === 1 ? "One browser" : `${visitors.length} browsers`}, last{" "}
                    {ago(visitors.reduce((x, y) => (x > y.lastSeen ? x : y.lastSeen), visitors[0]!.lastSeen))}
                  </dd>
                </div>
              )}
            </dl>
            {can(ws, "edit") && (
              <div className="mt-4 flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => setAsking("join")}>
                  <Merge /> Join with someone
                </Button>
                {ties.length > 1 && (
                  <Button variant="ghost" size="sm" onClick={() => setAsking("split")}>
                    <Split /> Someone else in here?
                  </Button>
                )}
              </div>
            )}
          </Side>
          {!!a.data?.counts.length && (
            <Side title="In all">
              <ul aria-label="Activity" className="grid gap-2 text-sm">
                {a.data.counts.map((x) => (
                  <li
                    key={x.event}
                    className="flex items-baseline justify-between gap-3"
                    title={`Last ${dayAgo(x.lastDay)}`}
                  >
                    <span className="min-w-0 truncate" title={x.event}>
                      {did(x.event)}
                    </span>
                    <span className="shrink-0 font-medium">{x.count === 1 ? "Once" : `${count(x.count)} times`}</span>
                  </li>
                ))}
              </ul>
            </Side>
          )}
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
                    <span
                      className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full ${c.granted ? "bg-flow text-flow-foreground" : "bg-fault text-fault-foreground"}`}
                    >
                      {c.granted ? (
                        <Check className="size-2.5" strokeWidth={3.5} />
                      ) : (
                        <X className="size-2.5" strokeWidth={3.5} />
                      )}
                    </span>
                    <span>
                      {words(purpose)}{" "}
                      <span className="text-muted-foreground">
                        {c.granted ? "allowed" : "refused"} {ago(c.at)}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                No answer kept yet. Your site&apos;s banner asks on their next visit.
              </p>
            )}
          </Side>
          <Side title="Details">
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
      <JoinDialog
        id={p.id}
        name={name}
        open={asking === "join"}
        onOpenChange={(o) => setAsking(o ? "join" : undefined)}
      />
      <SplitDialog
        id={p.id}
        name={name}
        ties={ties}
        open={asking === "split"}
        onOpenChange={(o) => setAsking(o ? "split" : undefined)}
      />
    </>
  );
}

// Why it is theirs (B278).
const Tied = ({ t }: { t: Tie | undefined }) =>
  t ? (
    <dd className="text-xs text-muted-foreground" title={when(t.at)}>
      {tieWords(t)}
    </dd>
  ) : null;

const dayAgo = (d: string) => (d === new Date().toISOString().slice(0, 10) ? "today" : ago(d));
type Counted = ProfileActivity["counts"][number] | undefined;
// B273: what they are worth and what brought them, before what they did.
function Worth({
  currency,
  bought,
  back,
  won,
  came,
}: {
  currency: string | null;
  bought: Counted;
  back: Counted;
  won: Counted;
  came: { source?: string | undefined; medium?: string | undefined; campaign?: string | undefined } | undefined;
}) {
  const refunded = back?.value ?? 0;
  const spent = Math.max(0, (bought?.value ?? 0) - refunded);
  const unrated = [...new Set([bought, won].flatMap((x) => x?.unrated ?? []))];
  const tiles: { label: string; value: string; note?: string }[] = [
    ...(bought
      ? [
          {
            label: "Spent",
            value: money(spent, currency),
            note:
              [
                refunded > 0 && `after ${money(refunded, currency)} back`,
                unrated.length > 0 && `and more in ${unrated.join(", ")}`,
              ]
                .filter(Boolean)
                .join(", ") || (bought.count > 1 ? `${money(bought.value / bought.count, currency)} an order` : ""),
          },
          {
            label: bought.count === 1 ? "Order" : "Orders",
            value: count(bought.count),
            note: `last ${dayAgo(bought.lastDay)}`,
          },
        ]
      : []),
    ...(won
      ? [
          {
            label: won.count === 1 ? "Sale closed" : "Sales closed",
            value: money(won.value, currency),
            note: `last ${dayAgo(won.lastDay)}`,
          },
        ]
      : []),
    ...(came
      ? [
          {
            label: "First came by",
            value: channelOf({ source: came.source ?? null, medium: came.medium ?? null, host: null, click: null }),
            note: came.campaign ?? "",
          },
        ]
      : []),
  ];
  if (!tiles.length) return null;
  return (
    <dl
      aria-label="What they're worth"
      className="mb-8 flex flex-wrap divide-x overflow-hidden rounded-xl border bg-card"
    >
      {tiles.map((t) => (
        <div key={t.label} className="min-w-40 flex-1 px-5 py-4">
          <dt className="text-sm text-muted-foreground">{t.label}</dt>
          <dd className="mt-0.5 truncate font-display text-2xl leading-tight font-semibold">{t.value}</dd>
          {t.note && <dd className="mt-0.5 truncate text-sm text-muted-foreground">{t.note}</dd>}
        </div>
      ))}
    </dl>
  );
}

function Touch({
  label,
  t,
}: {
  label: string;
  t: { source?: string | undefined; medium?: string | undefined; campaign?: string | undefined };
}) {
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
