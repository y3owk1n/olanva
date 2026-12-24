import { Link } from "react-router";
import { Megaphone } from "lucide-react";
import { InsideCampaign, type Asked } from "@/components/inside-campaign";
import { Mark } from "@/components/logo";
import { LinkTag, SpendLine, TAGS } from "@/components/spend-line";
import { Reveal } from "@/components/reveal";
import { Button } from "@/components/ui/button";
import { plural } from "@/lib/format";
import { money, PLATFORM, spendLine, type Performance } from "@/lib/insights";
import { can, useWorkspace } from "@/lib/workspace";

// B257: each campaign's cost over what it brought, on one scale, so a short pale bar over a long
// green one is money well spent.
export function Ads({ p, inside }: { p: Performance; inside?: Asked | undefined }) {
  const s = p.spend!;
  const top = Math.max(...s.campaigns.flatMap((r) => [r.spend, r.sales]), 1);
  const lost = s.campaigns.filter((r) => !r.matched && r.clicks > 0);
  const tags = TAGS.filter((t) => lost.some((r) => r.platform === t.platform));
  const thing = p.kind === "leads" ? "lead" : "order";
  return (
    <>
      <p className="mb-6 max-w-[60ch] text-lg leading-snug">{spendLine(p.kind, s)}</p>
      <div className="mb-4 flex gap-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-xs bg-muted-foreground/35" aria-hidden /> Spent
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-xs bg-flow" aria-hidden /> Brought in
        </span>
      </div>
      <ol aria-label="Ad campaigns" className="grid gap-5">
        {s.campaigns.map((r) => (
          <li key={`${r.platform} ${r.id}`} className="grid grid-cols-[minmax(0,1fr)] gap-3">
            <SpendLine
              name={r.campaign}
              note={
                <>
                  <Mark name={r.platform} className="size-3" />
                  {[r.platform === "other" ? "" : PLATFORM[r.platform], r.clicks > 0 && plural(r.clicks, "click")]
                    .filter(Boolean)
                    .join(", ")}
                </>
              }
              r={r}
              p={p}
              top={top}
            />
            {inside && r.split && <InsideCampaign r={r} p={p} asked={inside} />}
          </li>
        ))}
      </ol>
      <Keep p={p} />
      {s.ended.length > 0 && (
        <p className="mt-5 text-sm text-muted-foreground">
          {s.ended
            .map(
              (e) =>
                `${PLATFORM[e.platform]}'s costs stop on ${new Date(`${e.day}T12:00:00`).toLocaleDateString("en", { month: "short", day: "numeric" })}`,
            )
            .join(", and ")}
          . If its ads ran on, what they gave back looks better than it is.{" "}
          <Link
            to={`../spend?upload=${s.ended[0]!.platform}`}
            relative="path"
            className="font-medium text-foreground underline underline-offset-4 print:hidden"
          >
            Add the days since
          </Link>
        </p>
      )}
      {s.elsewhere && (
        <p className="mt-5 text-sm text-muted-foreground">
          {s.elsewhere.campaigns.length === 1
            ? s.elsewhere.campaigns[0]
            : plural(s.elsewhere.campaigns.length, "campaign")}
          , {money(s.elsewhere.spend, s.currency)}, only {s.elsewhere.campaigns.length === 1 ? "brings" : "bring"}{" "}
          {p.kind === "leads" ? "orders" : "leads"}, so{" "}
          {s.elsewhere.campaigns.length === 1 ? "it counts" : "they count"} under{" "}
          {p.kind === "leads" ? "Online sales" : "Leads"}.
        </p>
      )}
      {lost.length > 0 && (
        <div className="mt-6 rounded-lg bg-caution-soft px-4 py-3.5">
          <p>
            <span className="font-semibold">
              {lost.length === 1
                ? `${lost[0]!.campaign} can't be followed.`
                : `${plural(lost.length, "campaign")} can't be followed.`}
            </span>{" "}
            No visit carries {lost.length === 1 ? "its" : "their"} name, so its {thing}s don&apos;t show here. A tag on
            the ad&apos;s link fixes that from the next click on.
          </p>
          {tags.length > 0 && (
            <Reveal label="The tag to add" className="mt-2">
              <ul className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-4 text-sm">
                {tags.map((t) => (
                  <li key={t.name}>
                    <LinkTag t={t} />
                  </li>
                ))}
              </ul>
            </Reveal>
          )}
        </div>
      )}
    </>
  );
}

// B348: a return of 3 can still lose money, which only the business can know.
function Keep({ p }: { p: Performance }) {
  const { ws } = useWorkspace();
  const { margin, known } = p.profit;
  if (margin !== null)
    return (
      <p className="mt-5 text-sm text-muted-foreground">
        You keep {margin}% of each sale, so an ad has to give back {(100 / margin).toFixed(1)}x to pay for itself.
      </p>
    );
  if (known || !can(ws, "manage") || !p.spend!.sales) return null;
  return (
    <p className="mt-5 text-sm text-muted-foreground print:hidden">
      What they gave back isn&apos;t what you kept.{" "}
      <Link
        to="../settings?tab=money"
        relative="path"
        className="font-medium text-foreground underline underline-offset-4"
      >
        Say what a sale costs you
      </Link>{" "}
      to see which campaigns make money.
    </p>
  );
}

// For someone whose ads bring visitors, but whose costs aren't here.
export function ConnectAds() {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-dashed px-5 py-4 print:hidden">
      <Megaphone className="size-5 shrink-0 text-muted-foreground" aria-hidden />
      <p className="min-w-0 flex-1 basis-72">
        <span className="font-semibold">See what your ads give back.</span> Add what they cost, from a connected account
        or a file, and each campaign shows what it brought for it.
      </p>
      <Button asChild variant="outline">
        <Link to="../spend" relative="path">
          Add ad costs
        </Link>
      </Button>
    </div>
  );
}
