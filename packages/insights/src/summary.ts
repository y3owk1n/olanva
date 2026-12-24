import { eq } from "drizzle-orm";
import { workspaces, type Tx } from "@olanva/db";
import { goalsOf } from "./goals.js";
import { journeys, usual } from "./journeys.js";
import { performance } from "./performance.js";
import { dayOf, daysBefore, windowOf } from "./window.js";
import {
  goalLine,
  leak,
  leakLine,
  money,
  percent,
  productName,
  sideOf,
  spendLine,
  whatChanged,
  type Side,
} from "./words.js";

export type Figure = { label: string; value: string; moved: string | null };
export type Section = {
  side: Side;
  title: string | null;
  headline: string | null;
  figures: Figure[];
  notes: string[];
  days: { day: string; value: number }[];
  link: string;
};
export type Summary = { workspace: string; period: string; sections: Section[]; link: string };

const moved = (now: number, was: number | undefined): string | null => {
  if (was === undefined || (!was && !now)) return null;
  if (!was) return "none before";
  const change = now / was - 1;
  return Math.abs(change) < 0.005 ? "same as before" : `${change > 0 ? "up" : "down"} ${percent(Math.abs(change))}`;
};

// B254: the last 7 whole days where the reader is, for each way the workspace sells. Nothing at all
// gives no sections, so nobody is sent a page of zeros.
export async function summaryOf(
  tx: Tx,
  ws: string,
  at: { now: number; tz: string; publicUrl: string },
): Promise<Summary> {
  const [w] = await tx.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, ws));
  const today = dayOf(at.now, at.tz);
  const between = { from: daysBefore(today, 7), to: daysBefore(today, 1) };
  const { views } = await windowOf(tx, ws, { days: 7, tz: at.tz }, at.now);
  const base = `${at.publicUrl.replace(/\/$/, "")}/w/${ws}`;
  const sections: Section[] = [];
  const goals = await goalsOf(tx, ws, at.now);
  let period = "";
  for (const side of views) {
    const win = await windowOf(tx, ws, { days: 7, tz: at.tz, view: side, between }, at.now);
    const p = await performance(tx, win, "last");
    const day = (d: string) =>
      new Intl.DateTimeFormat("en", { day: "numeric", month: "short" }).format(new Date(`${d}T12:00:00`));
    period = `${day(p.series[0]!.day)} to ${day(p.series.at(-1)!.day)}`;
    const [t, was] = [p.totals, p.previous];
    if (!t.orders && !t.visitors && !t.won) continue;
    const j = await journeys(tx, win, "last", await usual(tx, win));
    const most = leak(side, j.reached, views.length > 1);
    const best = p.channels.find((c) => c.channel !== "Not known" && c.channel !== "Direct" && (c.sales || c.orders));
    const top = p.products[0];
    const n = (x: number) => x.toLocaleString("en");
    sections.push({
      side,
      title: views.length > 1 ? (side === "shop" ? "Online sales" : "Leads") : null,
      headline: whatChanged(p) ?? null,
      figures:
        side === "shop"
          ? [
              { label: "Sales", value: money(t.sales, p.currency), moved: moved(t.sales, was?.sales) },
              { label: "Orders", value: n(t.orders), moved: moved(t.orders, was?.orders) },
              { label: "Visitors", value: n(t.visitors), moved: moved(t.visitors, was?.visitors) },
            ]
          : [
              { label: "Leads", value: n(t.orders), moved: moved(t.orders, was?.orders) },
              { label: "Qualified", value: n(t.qualified), moved: moved(t.qualified, was?.qualified) },
              {
                label: "Won",
                value: t.sales ? money(t.sales, p.currency) : n(t.won),
                moved: moved(t.sales || t.won, was ? (t.sales ? was.sales : was.won) : undefined),
              },
            ],
      notes: [
        ...goals.filter((g) => sideOf(g.measure) === side && g.state !== "early").map(goalLine),
        ...(p.refunds.count ? [`${money(p.refunds.amount, p.currency)} was refunded, and is off these sales.`] : []),
        ...(p.spend ? [spendLine(side, p.spend)] : []),
        ...(best
          ? [
              `${best.channel} brought the most, ${best.sales ? money(best.sales, p.currency) : `${n(best.orders)} ${side === "leads" ? "leads" : "orders"}`}.`,
            ]
          : []),
        ...(top ? [`${productName(top)} sold best, ${n(top.units)} of them.`] : []),
        ...(most ? [leakLine(side, j.steps, most)] : []),
      ],
      days: p.series.map((d) => ({ day: d.day, value: side === "shop" ? d.sales : d.orders })),
      link: `${base}/performance?days=7${side === "leads" && views.length > 1 ? "&side=leads" : ""}`,
    });
  }
  return { workspace: w?.name ?? "", period, sections, link: `${base}/performance?days=7` };
}

const title = (s: Summary) => `${s.workspace}, ${s.period}`;

export function summaryText(s: Summary): string {
  return [
    title(s),
    ...s.sections.flatMap((x) => [
      "",
      ...(x.title ? [x.title] : []),
      ...(x.headline ? [x.headline] : []),
      ...x.figures.map((f) => `${f.label}: ${f.value}${f.moved ? ` (${f.moved})` : ""}`),
      ...x.notes,
    ]),
    "",
    `See more: ${s.link}`,
  ].join("\n");
}

// Slack reads < > & as markup, and a name in the numbers can hold any of them.
const slack = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function summarySlack(s: Summary): object {
  return {
    text: slack(title(s)),
    blocks: [
      { type: "header", text: { type: "plain_text", text: title(s).slice(0, 150) } },
      ...s.sections.flatMap((x) => [
        ...(x.title || x.headline
          ? [
              {
                type: "section",
                text: {
                  type: "mrkdwn",
                  text: [x.title && `*${x.title}*`, x.headline && slack(x.headline)].filter(Boolean).join("\n"),
                },
              },
            ]
          : []),
        {
          type: "section",
          fields: x.figures.map((f) => ({
            type: "mrkdwn",
            text: `${f.label}\n*${slack(f.value)}*${f.moved ? `  ${f.moved}` : ""}`,
          })),
        },
        ...(x.notes.length
          ? [{ type: "context", elements: x.notes.map((n) => ({ type: "mrkdwn", text: slack(n) })) }]
          : []),
        {
          type: "actions",
          elements: [
            {
              type: "button",
              text: { type: "plain_text", text: x.title ? `See ${x.title.toLowerCase()}` : "See performance" },
              url: x.link,
            },
          ],
        },
      ]),
    ],
  };
}

// Discord reads markdown. Mentions are off, so an event or product name can't ping a channel.
const discord = (t: string) => t.replace(/([\\*_~`|>#[\]])/g, "\\$1");
export function summaryDiscord(s: Summary): object {
  return {
    content: `**${discord(title(s))}**`,
    embeds: s.sections.map((x) => ({
      title: x.title ?? "Performance",
      url: x.link,
      color: 0x1c7570,
      ...(x.headline && { description: discord(x.headline) }),
      fields: [
        ...x.figures.map((f) => ({
          name: f.label,
          value: `**${discord(f.value)}**${f.moved ? `\n${f.moved}` : ""}`,
          inline: true,
        })),
        ...(x.notes.length ? [{ name: "Worth knowing", value: x.notes.map(discord).join("\n").slice(0, 1000) }] : []),
      ],
    })),
    allowed_mentions: { parse: [] },
  };
}

// Mail clients want tables and inline styles.
const html = (t: string) =>
  t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export function summaryHtml(s: Summary): string {
  const ink = "#2f2428";
  const quiet = "#6a5e64";
  const bars = (x: Section) => {
    const top = Math.max(1, ...x.days.map((d) => d.value));
    const name = (d: string) => new Intl.DateTimeFormat("en", { weekday: "short" }).format(new Date(`${d}T12:00:00`));
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0 4px"><tr>${x.days.map((d) => `<td width="14%" valign="bottom" align="center" style="height:72px;padding:0 4px"><div style="width:100%;max-width:36px;height:${Math.max(2, Math.round((d.value / top) * 70))}px;background:${d.value ? "#1c7570" : "#dae3ed"};border-radius:3px 3px 0 0;font-size:0;line-height:0">&nbsp;</div></td>`).join("")}</tr><tr>${x.days.map((d) => `<td align="center" style="padding-top:6px;font-size:12px;color:${quiet}">${name(d.day)}</td>`).join("")}</tr></table>`;
  };
  const section = (
    x: Section,
  ) => `<tr><td style="padding:24px 28px;background:#ffffff;border:1px solid #dae3ed;border-radius:22px">
${x.title ? `<div style="font-size:18px;font-weight:600;margin-bottom:6px">${html(x.title)}</div>` : ""}${x.headline ? `<div style="font-size:16px;line-height:1.5">${html(x.headline)}</div>` : ""}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:18px"><tr>${x.figures.map((f) => `<td width="33%" valign="top" style="padding-right:12px"><div style="font-size:13px;color:${quiet}">${html(f.label)}</div><div style="font-size:26px;font-weight:600;line-height:1.3">${html(f.value)}</div><div style="font-size:13px;color:${quiet}">${html(f.moved ?? "")}</div></td>`).join("")}</tr></table>
${bars(x)}
${x.notes.map((n) => `<div style="font-size:15px;line-height:1.5;margin-top:10px">${html(n)}</div>`).join("")}
<div style="margin-top:20px"><a href="${html(x.link)}" style="display:inline-block;background:${ink};color:#eef3f8;text-decoration:none;font-size:15px;padding:10px 18px;border-radius:12px">See what brought them</a></div>
</td></tr><tr><td style="height:16px;font-size:0">&nbsp;</td></tr>`;
  return `<!doctype html><html><body style="margin:0;background:#eef3f8;color:${ink};font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px"><tr><td style="padding-bottom:20px"><div style="font-size:15px;font-weight:600;color:#7d3150;margin-bottom:18px">Olanva</div><div style="font-size:24px;font-weight:600">${html(s.workspace)}</div><div style="font-size:15px;color:${quiet}">${html(s.period)}</div></td></tr>${s.sections.map(section).join("")}<tr><td style="font-size:12px;color:${quiet}">You get this every week from Olanva. Change it under Performance.</td></tr></table></td></tr></table></body></html>`;
}

// The moment a wall clock shows this day and hour in a time zone.
function zoned(y: number, m: number, d: number, hour: number, tz: string): number {
  const wall = Date.UTC(y, m, d, hour);
  const offset = (at: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hourCycle: "h23",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
      })
        .formatToParts(new Date(at))
        .map((x) => [x.type, Number(x.value)]),
    );
    return Date.UTC(p["year"]!, p["month"]! - 1, p["day"]!, p["hour"]!, p["minute"]!) - at;
  };
  // Twice, as the first guess can land across a clock change.
  const guess = wall - offset(wall);
  return wall - offset(guess);
}
// The next time it is this hour there, after now.
export function nextDaily(now: number, hour: number, tz: string): Date {
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(now)).split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const today = zoned(y, m - 1, d, hour, tz);
  return new Date(today > now ? today : zoned(y, m - 1, d + 1, hour, tz));
}
// The next time it is this weekday (1 is Monday) and hour there, after now.
export function nextWeekly(now: number, at: { day: number; hour: number; tz: string }): Date {
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: at.tz })
    .format(new Date(now))
    .split("-")
    .map(Number) as [number, number, number];
  const today = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
  for (const add of [0, 7]) {
    const t = zoned(y, m - 1, d + ((at.day - today + 7) % 7) + add, at.hour, at.tz);
    if (t > now) return new Date(t);
  }
  return new Date(now + 7 * 86_400_000);
}
