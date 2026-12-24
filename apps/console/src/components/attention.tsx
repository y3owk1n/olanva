import type { Attention as Item } from "@olanva/api-types";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { get, type ChecklistItem } from "@/lib/api";
import { ago, plural } from "@/lib/format";
import { money, PLATFORM, type Performance } from "@/lib/insights";
import { cn } from "@/lib/utils";
import { useWorkspace } from "@/lib/workspace";

type Line = { key: string; bad?: boolean; title: string; text: ReactNode; to?: string; action?: string };

const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en", { month: "short", day: "numeric" });
const gb = (bytes: number) => Number((bytes / 1e9).toFixed(bytes < 1e10 ? 1 : 0));
const stop = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

function line(i: Item): Line {
  if (i.kind === "alert")
    return {
      key: `alert ${i.message}`,
      bad: true,
      title: stop(i.message),
      text: `You asked to be told. Since ${ago(i.at)}.`,
      to: "health",
      action: "Take a look",
    };
  if (i.kind === "source")
    return {
      key: i.id,
      bad: true,
      title: `${i.title} can't be read.`,
      text: stop(i.error),
      to: `sources/${i.id}`,
      action: "Fix it",
    };
  if (i.kind === "failed")
    return {
      key: `failed ${i.destination}`,
      bad: true,
      title: `${plural(i.events, "event")} didn't reach ${i.title}.`,
      text: "In the last day. See what it answered, then send them again.",
      to: `health#${i.destination}`,
      action: "See why",
    };
  if (i.kind === "warehouse")
    return {
      key: `load ${i.destination}`,
      bad: true,
      title: `${i.title} stopped loading.`,
      text: stop(i.error),
      to: `destinations/${i.destination}`,
      action: "Fix it",
    };
  if (i.kind === "audience")
    return {
      key: `audience ${i.audience} ${i.title}`,
      bad: true,
      title: `The audience ${i.audience} didn't reach ${i.title}.`,
      text: stop(i.error),
      to: "audiences",
      action: "Open audiences",
    };
  if (i.kind === "site")
    return {
      key: `site ${i.origin}`,
      bad: true,
      title: `Visits to ${i.origin.replace(/^https?:\/\//, "")} aren't counted.`,
      text: "The tag is there, but that address isn't on your website's list. Add it if it's yours.",
      to: `sources/${i.id}`,
      action: "Add it",
    };
  if (i.kind === "expiring")
    return {
      key: `expiring ${i.source ?? i.destination}`,
      title: `${i.title} stops by ${day(i.day)}.`,
      text: `Its access lasts ${i.days} days. Renew it before then, and nothing is missed.`,
      to: i.source ? `sources/${i.source}` : `destinations/${i.destination}`,
      action: "Renew it",
    };
  if (i.kind === "disk")
    return {
      key: "disk",
      bad: true,
      title: "The server's disk is nearly full.",
      text:
        i.slots !== undefined && i.slots < 0.1
          ? "It can hold few more files, however much room is left. When it runs out, nothing more is collected. Keep the raw log for fewer days, or get a bigger one."
          : `${gb(i.free)} GB of ${gb(i.size)} is left. When it runs out, nothing more is collected. Make room on it, or get a bigger one.`,
    };
  return {
    key: `costs ${i.platform}`,
    title: `${PLATFORM[i.platform] ?? i.platform}'s ad costs stop on ${day(i.day)}.`,
    text: "Until the days since are added, its ads look better than they are.",
    to: `spend?upload=${i.platform}`,
    action: "Add them",
  };
}

// What the numbers themselves are missing.
function missing(p: Performance): Line[] {
  const unrated = p.paid.filter((x) => x.value === null && x.amount);
  const lost = p.spend?.campaigns.filter((c) => !c.matched && c.clicks > 0) ?? [];
  const thing = p.kind === "leads" ? "leads" : "orders";
  return [
    ...(unrated.length
      ? [
          {
            key: "unrated",
            title: `${unrated.map((x) => money(x.amount, x.currency)).join(" and ")} isn't in your sales.`,
            text: "There's no exchange rate for it. Give one, and it counts.",
            to: "settings?tab=money",
            action: "Give a rate",
          },
        ]
      : []),
    ...(p.bare
      ? [
          {
            key: "bare",
            title: `${plural(p.bare, "order")} came with no currency.`,
            text: "Say what your site charges in, and they count.",
            to: "settings?tab=money",
            action: "Say which",
          },
        ]
      : []),
    ...(lost.length
      ? [
          {
            key: "lost",
            title:
              lost.length === 1
                ? `Your ad ${lost[0]!.campaign} can't be followed.`
                : `${lost.length} ad campaigns can't be followed.`,
            text: `You pay for ${lost.length === 1 ? "it" : "them"}, but no visit carries ${lost.length === 1 ? "its name" : "their names"}, so the ${thing} ${lost.length === 1 ? "it brings" : "they bring"} don't show. A tag on the link fixes that.`,
            to: `performance?days=7${p.kind === "leads" ? "&view=leads" : ""}`,
            action: "Get the tag",
          },
        ]
      : []),
  ];
}

// B274: what someone has to do something about, before the numbers it may have changed.
// quiet says so when there is nothing, which is worth knowing once setup is done.
export function Attention({
  warnings = [],
  numbers,
  quiet = false,
}: {
  warnings?: ChecklistItem[];
  numbers?: Performance | undefined;
  quiet?: boolean;
}) {
  const { path } = useWorkspace();
  const q = useQuery({
    queryKey: ["attention", path],
    queryFn: () => get<{ items: Item[] }>(`${path}/attention`).then((r) => r.items),
    refetchInterval: 30_000,
  });
  // Nothing moves the page when it can't be read, as each trouble shows on its own page too.
  if (!q.data) return null;
  const lines: Line[] = [
    ...q.data.map(line),
    ...warnings.map((w) => ({
      key: w.id,
      title: w.warning ?? w.title,
      text: `${w.title}.${w.lastSeenAt ? ` Last seen ${ago(w.lastSeenAt)}.` : ""}`,
    })),
    ...(numbers ? missing(numbers) : []),
  ];
  if (!lines.length)
    return quiet ? (
      <p className="mb-6 flex items-center gap-2 text-sm text-muted-foreground">
        <CircleCheck className="size-4 text-flow" aria-hidden /> Everything is working. Nothing needs you.
      </p>
    ) : null;
  return (
    <section aria-labelledby="look" className="mb-8 rounded-xl border bg-card">
      <h2 id="look" className="px-5 pt-4 pb-1 text-lg font-semibold">
        Needs a look
      </h2>
      <ul aria-labelledby="look" className="divide-y">
        {lines.map((l) => (
          <li key={l.key} className="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-5 py-3.5">
            <TriangleAlert
              className={cn("size-5 shrink-0 self-start", l.bad ? "text-fault" : "text-caution")}
              aria-label={l.bad ? "Broken" : "Worth a look"}
            />
            <p className="min-w-0 flex-1 basis-60">
              <span className="block font-medium">{l.title}</span>
              <span className="line-clamp-4 text-sm sm:line-clamp-2 text-muted-foreground">{l.text}</span>
            </p>
            {l.to && (
              <Button asChild variant="outline" size="sm" className="max-sm:ml-9">
                <Link to={l.to}>{l.action}</Link>
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
