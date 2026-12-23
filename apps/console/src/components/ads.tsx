import { Link } from "react-router";
import { Megaphone } from "lucide-react";
import { CopyButton } from "@/components/copy-button";
import { Mark } from "@/components/logo";
import { Reveal } from "@/components/reveal";
import { Button } from "@/components/ui/button";
import { count, plural } from "@/lib/format";
import { money, PLATFORM, spendLine, type Performance, type Spend } from "@/lib/insights";
import { cn } from "@/lib/utils";
import { can, useWorkspace } from "@/lib/workspace";

// The tag that lets a sale name the ad that brought it, for each platform's own link settings.
const TAGS = [
  {
    platform: "meta",
    name: "Meta",
    where: "In each ad, under Tracking, URL parameters",
    tag: "utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.name}}",
  },
  {
    platform: "google",
    name: "Google Ads",
    where: "In Account settings, under Tracking, Final URL suffix",
    tag: "utm_source=google&utm_medium=cpc&utm_campaign={campaignid}",
  },
  {
    platform: "linkedin",
    name: "LinkedIn",
    where: "In each campaign, under URL parameters",
    tag: "utm_source=linkedin&utm_medium=paid_social&utm_campaign={{CAMPAIGN_NAME}}",
  },
  {
    platform: "tiktok",
    name: "TikTok",
    where: "In each ad, under URL, Build URL parameters",
    tag: "utm_source=tiktok&utm_medium=paid_social&utm_campaign=__CAMPAIGN_NAME__",
  },
  {
    platform: "snapchat",
    name: "Snapchat",
    where: "At the end of each ad's website address",
    tag: "utm_source=snapchat&utm_medium=paid_social&utm_campaign={{campaign.name}}",
  },
  {
    platform: "pinterest",
    name: "Pinterest",
    where: "At the end of each ad's destination link",
    tag: "utm_source=pinterest&utm_medium=paid_social&utm_campaign={campaignname}",
  },
  {
    platform: "reddit",
    name: "Reddit",
    where: "In each ad, under URL parameters",
    tag: "utm_source=reddit&utm_medium=paid_social&utm_campaign={{CAMPAIGN_ID}}",
  },
  {
    platform: "openai",
    name: "ChatGPT Ads",
    where: "In each campaign, in the landing page's query string",
    tag: "utm_source=openai&utm_medium=paid&utm_campaign={campaign_id}",
  },
  // It writes its own.
  {
    platform: "microsoft",
    name: "Microsoft Ads",
    where: "In Account settings, turn on auto-tagging with UTM tags",
    tag: null,
  },
];

type Row = Spend["campaigns"][number];
const gave = (r: Row) => (r.sales > 0 && r.spend > 0 ? r.sales / r.spend : null);

// B257: each campaign's cost over what it brought, on one scale, so a short pale bar over a long
// green one is money well spent.
export function Ads({ p }: { p: Performance }) {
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
        {s.campaigns.map((r) => {
          const back = gave(r);
          return (
            <li
              key={`${r.platform} ${r.campaign}`}
              className="grid items-start gap-x-6 gap-y-2 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_8.5rem]"
            >
              <span className="min-w-0">
                <span className="block truncate font-medium" title={r.campaign}>
                  {r.campaign}
                </span>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Mark name={r.platform} className="size-3" />
                  {[r.platform === "other" ? "" : PLATFORM[r.platform], r.clicks > 0 && plural(r.clicks, "click")]
                    .filter(Boolean)
                    .join(", ")}
                </span>
              </span>
              <span className="grid gap-1 pt-1.5">
                <Bar size={r.spend / top} tone="bg-muted-foreground/35" label={money(r.spend, s.currency)} />
                <Bar
                  size={r.sales / top}
                  tone="bg-flow"
                  label={r.sales ? money(r.sales, s.currency) : r.matched ? "Nothing yet" : "Not known"}
                />
              </span>
              <span className="sm:text-right">
                {back !== null ? (
                  <>
                    <span
                      className={cn(
                        "block text-lg leading-tight font-semibold",
                        (r.made !== null ? r.made < r.spend : back < 1) && "text-fault",
                      )}
                    >
                      {back.toFixed(1)}x
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      back, {plural(p.kind === "leads" ? r.won : r.orders, p.kind === "leads" ? "sale" : "order")}
                    </span>
                    {r.made !== null && (
                      <span className={cn("block text-xs font-medium", r.made < r.spend ? "text-fault" : "text-flow")}>
                        {r.made < r.spend ? "Lost" : "Kept"} {money(Math.abs(r.made - r.spend), s.currency)}
                      </span>
                    )}
                    {p.kind === "shop" && r.orders > 0 && (
                      <span className="block text-xs text-muted-foreground">
                        {r.fresh ? `${count(r.fresh)} new, ${money(r.spend / r.fresh, s.currency)} each` : "Nobody new"}
                      </span>
                    )}
                  </>
                ) : r.orders > 0 ? (
                  <>
                    <span className="block text-lg leading-tight font-semibold">
                      {money(r.spend / r.orders, s.currency)}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      a {thing}, {count(r.orders)} in all
                    </span>
                  </>
                ) : (
                  <span className="block pt-0.5 text-sm text-muted-foreground">
                    {r.matched ? `No ${thing} yet` : "Can't tell"}
                  </span>
                )}
              </span>
            </li>
          );
        })}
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
              <ul className="mt-3 grid gap-4 text-sm">
                {tags.map((t) => (
                  <li key={t.name}>
                    <p>
                      <span className="font-medium">{t.name}.</span> {t.where}.
                    </p>
                    {t.tag && (
                      <div className="mt-1.5 flex items-center gap-2 rounded-md border bg-card py-1 pr-1 pl-3">
                        <code className="min-w-0 flex-1 truncate text-xs">{t.tag}</code>
                        <CopyButton value={t.tag} label={`Copy the ${t.name} tag`} />
                      </div>
                    )}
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

function Bar({ size, tone, label }: { size: number; tone: string; label: string }) {
  return (
    <span className="flex items-center gap-2.5">
      <span
        aria-hidden
        className={cn("h-3 shrink-0 rounded-r-sm transition-[width] duration-500 ease-out", tone)}
        style={{ width: `${Math.max(size ? 0.5 : 0, size * 78)}%` }}
      />
      <span className="text-xs whitespace-nowrap">{label}</span>
    </span>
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
