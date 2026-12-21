import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, Search, UserRound, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { PageHeader } from "@/app/shell";
import { ApiFailure, get, type Profile, type ProfileActivity } from "@/lib/api";
import { ago, count, eventLabel, when } from "@/lib/format";
import { Failed, showError, useWorkspace } from "@/lib/workspace";

const ID_WORDS: Record<string, string> = { email: "Email", phone: "Phone", user_id: "User id", anonymous_id: "Visitor id" };
const CLICK_WORDS: Record<string, string> = {
  gclid: "Google Ads click",
  gbraid: "Google Ads click",
  wbraid: "Google Ads click",
  fbclid: "Meta click",
  fbc: "Meta click",
  ttclid: "TikTok click",
  msclkid: "Microsoft Ads click",
  li_fat_id: "LinkedIn click",
};
const money = new Intl.NumberFormat("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const words = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const shown = (v: unknown) => (v === null || v === undefined ? "none" : typeof v === "object" ? JSON.stringify(v) : String(v));

// What to look a person up by, read from what was typed. A plain id is tried as a user id, then as a visitor id.
function typesFor(q: string): string[] {
  if (q.includes("@")) return ["email", "user_id"];
  if (/^\+?[\d\s().-]{7,}$/.test(q)) return ["phone", "user_id"];
  return ["user_id", "anonymous_id"];
}

// B214: find a person from one box.
export function Profiles() {
  const { path } = useWorkspace();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [missed, setMissed] = useState<string>();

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
      <PageHeader title="Profiles" lede="Everything Fluxwren knows about one person, across every device and tool." />
      <form onSubmit={(e) => void find(e)} className="max-w-xl">
        <InputGroup className="h-11 bg-card">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput name="q" aria-label="Find a person" placeholder="Email, phone, user id or visitor id" autoFocus />
          <InputGroupAddon align="inline-end">
            <InputGroupButton type="submit" variant="default" size="sm" disabled={busy}>
              {busy && <Spinner />}
              Find
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </form>
      {missed ? (
        <Empty className="mt-6 max-w-xl animate-in border duration-200 fade-in">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <UserRound />
            </EmptyMedia>
            <EmptyTitle>No one found for {missed}</EmptyTitle>
            <EmptyDescription>A person shows up once an event carries one of their identifiers, and the identity purpose is granted.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">An event&apos;s page also links to the person it came from.</p>
      )}
    </>
  );
}

// The name a marketer would call them by.
function nameOf(p: Profile): string {
  const t = (k: string) => (typeof p.traits[k]?.value === "string" ? (p.traits[k]!.value as string) : undefined);
  const full = t("name") ?? ([t("first_name") ?? t("firstName"), t("last_name") ?? t("lastName")].filter(Boolean).join(" ") || undefined);
  const id = (type: string) => p.identifiers.find((i) => i.type === type)?.value;
  return full ?? id("email") ?? id("phone") ?? id("user_id") ?? "Anonymous visitor";
}

export function ProfileView() {
  const { path } = useWorkspace();
  const { profileId = "" } = useParams();
  const q = useQuery({ queryKey: ["profile", path, profileId], queryFn: () => get<{ profile: Profile }>(`${path}/profiles/${profileId}`).then((r) => r.profile) });
  const a = useQuery({ queryKey: ["profile-activity", path, profileId], queryFn: () => get<ProfileActivity>(`${path}/profiles/${profileId}/activity`) });
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  const p = q.data;
  if (!p) return null;
  const name = nameOf(p);
  const initials = name === "Anonymous visitor" ? "?" : name.replace(/@.*/, "").split(/[\s._-]+/).slice(0, 2).map((x) => x[0]?.toUpperCase()).join("");
  const traits = Object.entries(p.traits)
    .filter(([k]) => !/^(first|last)_utm_/.test(k))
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

  return (
    <>
      <Link to=".." relative="path" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Profiles
      </Link>
      <PageHeader
        title={name}
        icon={<span className="grid size-12 shrink-0 place-items-center rounded-full bg-primary text-lg font-semibold text-primary-foreground">{initials}</span>}
        meta={<span title={when(p.createdAt)}>First seen {ago(p.createdAt)}</span>}
      />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid min-w-0 content-start gap-6">
          <section aria-labelledby="activity" className="rounded-xl border bg-card">
            <h2 id="activity" className="px-5 pt-4 text-lg font-semibold">
              What they did
            </h2>
            {a.data ? (
              a.data.counts.length ? (
                <ul aria-label="Activity" className="mt-2 divide-y">
                  {a.data.counts.map((c) => (
                    <li key={c.event} className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 px-5 py-3">
                      <span className="min-w-0 flex-1 font-medium">{c.event}</span>
                      <span className="tabular-nums">{c.count === 1 ? "Once" : `${count(c.count)} times`}</span>
                      {c.value > 0 && <span className="text-muted-foreground tabular-nums">worth {money.format(c.value)}</span>}
                      <span className="w-full text-sm text-muted-foreground sm:w-28 sm:text-right">last {c.lastDay === new Date().toISOString().slice(0, 10) ? "today" : ago(c.lastDay)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="px-5 pt-1 pb-4 text-sm text-muted-foreground">No tracked events yet. Page views and identifies are in recent events below.</p>
              )
            ) : (
              <div className="grid place-items-center py-8">
                <Spinner />
              </div>
            )}
          </section>
          <section aria-labelledby="recent" className="rounded-xl border bg-card">
            <h2 id="recent" className="px-5 pt-4 text-lg font-semibold">
              Recent events
            </h2>
            {a.data && a.data.recent.length > 0 ? (
              <ol aria-label="Recent events" className="mt-2 divide-y">
                {a.data.recent.map((e) => (
                  <li key={`${e.eventId}-${e.source}`} className="relative flex items-baseline gap-4 px-5 py-2.5 hover:bg-muted/50">
                    <Link to={`../../events/${e.eventId}`} relative="path" className="min-w-0 flex-1 truncate font-medium after:absolute after:inset-0">
                      {eventLabel(e)}
                    </Link>
                    <span className="text-sm text-muted-foreground max-sm:hidden">{e.source}</span>
                    <span className="w-28 text-right text-sm text-muted-foreground" title={when(e.receivedAt)}>
                      {ago(e.receivedAt)}
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              a.data && <p className="px-5 pt-1 pb-4 text-sm text-muted-foreground">Nothing in the recent event window.</p>
            )}
          </section>
        </div>
        <aside className="min-w-0 self-start divide-y rounded-xl border bg-card">
          <Side title="Known as">
            <dl className="grid gap-2.5 text-sm">
              {p.identifiers.map((i) => (
                <div key={`${i.type}:${i.value}`} className="min-w-0">
                  <dt className="text-muted-foreground">{ID_WORDS[i.type] ?? words(i.type)}</dt>
                  <dd className="truncate" title={i.value}>
                    {i.value}
                  </dd>
                </div>
              ))}
            </dl>
          </Side>
          <Side title="Audiences">
            {a.data?.audiences.length ? (
              <div className="flex flex-wrap gap-1.5">
                {a.data.audiences.map((m) => (
                  <Badge key={m.audience} variant="secondary" title={`Joined ${when(m.joinedAt)}`} asChild>
                    <Link to="../../audiences" relative="path">
                      {m.audience}
                    </Link>
                  </Badge>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{a.data ? "In no audience right now." : "Loading"}</p>
            )}
          </Side>
          <Side title="Consent">
            {consent.length ? (
              <ul className="grid gap-2 text-sm">
                {consent.map(([purpose, c]) => (
                  <li key={purpose} className="flex items-start gap-2">
                    <span className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full text-white ${c.granted ? "bg-flow" : "bg-fault"}`}>
                      {c.granted ? <Check className="size-2.5" strokeWidth={3.5} /> : <X className="size-2.5" strokeWidth={3.5} />}
                    </span>
                    <span>
                      <span className="font-medium">{purpose}</span> <span className="text-muted-foreground">{c.granted ? "granted" : "refused"} {ago(c.at)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing stored. Their site events carry the banner&apos;s answer as they happen.</p>
            )}
          </Side>
          {(clicks.length > 0 || first) && (
            <Side title="Came from">
              <dl className="grid gap-2.5 text-sm">
                {first && <Touch label="First visit" t={first} />}
                {last && last.at !== first?.at && <Touch label="Latest visit" t={last} />}
                {clicks.map(([type, k]) => (
                  <div key={type} className="min-w-0">
                    <dt>{CLICK_WORDS[type] ?? words(type)}</dt>
                    <dd className="truncate text-muted-foreground" title={k.value}>
                      {ago(k.capturedAt)}
                    </dd>
                  </div>
                ))}
              </dl>
            </Side>
          )}
          <Side title="Traits">
            {traits.length ? (
              <dl className="grid gap-2.5 text-sm">
                {traits.map(([k, t]) => (
                  <div key={k} className="min-w-0">
                    <dt className="text-muted-foreground">{words(k)}</dt>
                    <dd className="break-words">{shown(t.value)}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-sm text-muted-foreground">None yet.</p>
            )}
          </Side>
        </aside>
      </div>
      {p.refused.length > 0 && (
        <p className="mt-6 text-sm text-muted-foreground">
          {p.refused.length === 1 ? "One link was" : `${p.refused.length} links were`} refused for this person, so a shared device did not join two people.
        </p>
      )}
      <div className="mt-8">
        <Button asChild variant="outline" size="sm">
          <Link to=".." relative="path">
            Find someone else
          </Link>
        </Button>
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
