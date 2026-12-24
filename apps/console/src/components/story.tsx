import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  BadgeCheck,
  Undo2,
  Eye,
  Handshake,
  Heart,
  LogIn,
  Mail,
  MessageCircle,
  MousePointer2,
  ShoppingBag,
  ShoppingCart,
  WalletCards,
  type LucideIcon,
} from "lucide-react";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { get } from "@/lib/api";
import { ago, eventLabel, plural, when } from "@/lib/format";
import { money, productName, type Did, type Visit } from "@/lib/insights";
import { cn } from "@/lib/utils";
import { Failed, useWorkspace } from "@/lib/workspace";
import { lost } from "@/lib/missing";

type Line = { key: string; icon: LucideIcon; text: string; what?: string; paid?: string; eventId: string };

export const KNOWN: Record<string, { icon: LucideIcon; text: string }> = {
  "Product Viewed": { icon: Eye, text: "Looked at" },
  "Product Added": { icon: ShoppingCart, text: "Added to cart" },
  "Product Removed": { icon: ShoppingCart, text: "Took out of the cart" },
  "Wishlist Added": { icon: Heart, text: "Saved" },
  "Product Added to Wishlist": { icon: Heart, text: "Saved" },
  "Checkout Started": { icon: WalletCards, text: "Started checkout" },
  "Order Completed": { icon: ShoppingBag, text: "Bought" },
  "Order Refunded": { icon: Undo2, text: "Got money back" },
  "Signed Up": { icon: LogIn, text: "Signed up" },
  "Heard About Us": { icon: MessageCircle, text: "Said how they heard about you" },
  "WhatsApp Opened": { icon: MessageCircle, text: "Opened a WhatsApp chat" },
  "Lead Created": { icon: Mail, text: "Became a lead" },
  "Lead Qualified": { icon: BadgeCheck, text: "Was qualified" },
  "Lead Converted": { icon: BadgeCheck, text: "Was qualified" },
  "Deal Won": { icon: Handshake, text: "Became a customer" },
};
// The events a sale is.
const PAID = new Set(["Order Completed", "Deal Won"]);
const sold = (l: Line) =>
  (l.paid !== undefined && !l.paid.startsWith("-")) || l.text === "Bought" || l.text === "Became a customer";
const list = (names: string[]) => {
  const once = [...new Set(names)];
  return new Intl.ListFormat("en").format(once.length > 4 ? [...once.slice(0, 3), `${once.length - 3} more`] : once);
};

// A visit's events as sentences. The same thing done in a row reads as one, and an identify is
// Olanva's news, not theirs.
function lines(did: Did[]): Line[] {
  const out: (Line & { name: string; items: string[]; times: number })[] = [];
  for (const d of did) {
    if (d.type === "identify" || d.type === "alias" || d.type === "group") continue;
    const name = d.type === "track" ? (d.name ?? "Track") : d.type;
    const items = d.page ? [d.page] : d.products.map(productName);
    const last = out.at(-1);
    if (last && last.name === name && !PAID.has(name)) {
      last.items.push(...items);
      last.times += 1;
      continue;
    }
    const known = KNOWN[name];
    out.push({
      key: d.eventId,
      eventId: d.eventId,
      name,
      items,
      times: 1,
      icon: known?.icon ?? MousePointer2,
      text: known?.text ?? (d.type === "page" ? (d.page ? "Opened" : "Opened a page") : eventLabel(d)),
      ...(PAID.has(name) && d.value !== null && { paid: money(d.value, d.currency) }),
      ...(name === "Order Refunded" && d.value && { paid: money(-Math.abs(d.value), d.currency) }),
    });
  }
  return out.map((l) => ({
    ...l,
    text: l.name === "page" && l.times > 1 && !l.items.length ? `Opened ${plural(l.times, "page")}` : l.text,
    ...(l.items.length
      ? { what: list(l.items) }
      : l.times > 1 && l.name !== "page"
        ? { what: `${l.times} times` }
        : {}),
  }));
}

const day = (at: string) =>
  new Intl.DateTimeFormat("en", { weekday: "long", day: "numeric", month: "long" }).format(new Date(at));
const clock = (at: string) => new Intl.DateTimeFormat("en", { timeStyle: "short" }).format(new Date(at));

// Where a visit was, or what told of it.
const PLACE: Record<string, string> = {
  store: "In a store",
  phone: "By phone",
  other: "Off your site",
  file: "From a file",
  marked: "Marked by your team",
};
// B249: how someone came, what they did and what they bought, a visit at a time.
export function Story({ profileId }: { profileId: string }) {
  const { path } = useWorkspace();
  const q = useQuery({
    queryKey: ["story", path, profileId],
    queryFn: () => get<{ visits: Visit[]; more: boolean }>(`${path}/profiles/${profileId}/story`),
  });
  if (lost(q)) return <Failed error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64 rounded-xl" />;
  const visits = q.data.visits.map((v) => ({ v, did: lines(v.did) })).filter((x) => x.did.length);
  if (!visits.length)
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>No visits yet</EmptyTitle>
          <EmptyDescription>What they do on your site shows up here, a visit at a time.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  const first = visits.length - 1;
  return (
    <section aria-labelledby="story" className="min-w-0">
      <h2 id="story" className="mb-4 text-xl font-semibold">
        Their story
      </h2>
      <ol aria-label="Visits" className="grid">
        {visits.map(({ v, did }, i) => {
          const bought = did.some(sold);
          return (
            <li key={v.at} className="relative grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-4 pb-7 last:pb-0">
              {i < first && <span aria-hidden className="absolute top-3 -bottom-1 left-[9px] w-0.5 bg-border" />}
              <span
                aria-hidden
                className={cn(
                  "relative mt-1.5 ml-1 size-3 rounded-full border-2",
                  bought ? "border-flow bg-flow ring-4 ring-flow/15" : "border-muted-foreground/60 bg-background",
                )}
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <h3 className="font-semibold">
                    {v.place
                      ? (PLACE[v.place] ?? `In ${v.place}`)
                      : v.channel === null
                        ? `From ${v.source}`
                        : v.channel === "Direct"
                          ? i === first && !q.data.more
                            ? "Came for the first time"
                            : "Came back"
                          : `Came from ${v.channel}`}
                    {v.campaign && <span className="font-normal text-muted-foreground">, {v.campaign}</span>}
                  </h3>
                  <span className="text-sm text-muted-foreground" title={when(v.at)}>
                    {day(v.at)}, {clock(v.at)}
                  </span>
                </div>
                <ul className="mt-2.5 grid gap-px overflow-hidden rounded-lg border bg-border">
                  {did.map((l) => (
                    <li
                      key={l.key}
                      className={cn(
                        "relative flex items-center gap-3 px-4 py-2.5",
                        sold(l) ? "bg-[color-mix(in_oklab,var(--flow)_9%,var(--card))]" : "bg-card",
                      )}
                    >
                      <l.icon
                        className={cn("size-4 shrink-0", sold(l) ? "text-flow" : "text-muted-foreground")}
                        aria-hidden
                      />
                      <Link
                        to={`../../events/${l.eventId}`}
                        relative="path"
                        className="min-w-0 flex-1 outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
                      >
                        <span className="font-medium">{l.text}</span>
                        {l.what && <span className="text-muted-foreground"> {l.what}</span>}
                      </Link>
                      {l.paid && <span className="font-semibold">{l.paid}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            </li>
          );
        })}
      </ol>
      <p className="mt-5 pl-9 text-sm text-muted-foreground">
        {q.data.more && <>Earlier visits, before {ago(visits.at(-1)!.v.at)}, aren&apos;t shown. </>}
        <Link
          to={`../../events?profile=${profileId}`}
          relative="path"
          className="font-medium text-foreground underline underline-offset-4"
        >
          See every event
        </Link>
      </p>
    </section>
  );
}
