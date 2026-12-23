import { CLICK_PARAMS } from "@olanva/cookies";

// D38: the channel a visit came by, in the words marketers use. From the campaign on the link,
// else the ad click id, else the site it came from.
export type Touch = { source: string | null; medium: string | null; host: string | null; click: string | null };

const CLICK = new RegExp(`[?&](${CLICK_PARAMS.join("|")})=`);
const SEARCH = /(^|\.)(google|bing|duckduckgo|yahoo|ecosia|baidu|yandex|qwant|startpage|naver|brave)\./;
const SOCIAL =
  /(^|\.)(facebook|instagram|threads|tiktok|pinterest|reddit|linkedin|youtube|snapchat|twitter|x|t|whatsapp|telegram|discord)(\.|$)/;
const ASSISTANT = /(^|\.)(chatgpt|openai|perplexity|claude|gemini\.google|copilot\.microsoft)(\.|$)/;
const PAID = /^(cpc|ppc|cpm|cpv|paid.*|.*[_-]?paid|display|retargeting|ads?)$/;
const MAIL = /(^|[^a-z])(e-?mail|newsletter)/;

export function channelOf(t: Touch): string {
  const source = (t.source ?? "").toLowerCase();
  const medium = (t.medium ?? "").toLowerCase();
  const host = (t.host ?? "").toLowerCase();
  const social = SOCIAL.test(source) || SOCIAL.test(host) || medium.includes("social");
  if (PAID.test(medium))
    return social ? "Paid social" : medium === "display" || medium === "cpm" ? "Display ads" : "Paid search";
  if (MAIL.test(medium) || MAIL.test(source)) return "Email";
  if (medium === "sms" || medium === "whatsapp") return "SMS";
  if (/^affiliates?$/.test(medium)) return "Affiliates";
  if (/^(qr|print)$/.test(medium)) return "Print and QR";
  // fbclid is on every link out of Facebook, paid or not, so it only says social.
  if (t.click && /^(gclid|gbraid|wbraid|msclkid|oppref)$/i.test(t.click)) return "Paid search";
  if (t.click && /^(ttclid|rdt_cid)$/i.test(t.click)) return "Paid social";
  if (social || t.click) return "Social";
  if (ASSISTANT.test(source) || ASSISTANT.test(host)) return "AI assistants";
  if (medium === "organic" || SEARCH.test(host)) return "Search";
  if (source) return "Other campaigns";
  if (host) return "Other sites";
  return "Direct";
}

// Whose paid ad a visit came by, or null (B257). fbclid is on unpaid links too, so Meta's ads need
// a paid tag. The others put their own click id only on ads.
const PLATFORMS: [name: string, sources: RegExp, clicks: RegExp][] = [
  ["google", /^(google|youtube|gads|adwords|google[_ -]?ads)$/, /^(gclid|gbraid|wbraid)$/i],
  ["meta", /^(facebook|fb|instagram|ig|meta|an|messenger|threads|facebook[_ -]?ads|meta[_ -]?ads)$/, /^$/],
  ["microsoft", /^(bing|microsoft|msn|bing[_ -]?ads)$/, /^msclkid$/i],
  ["tiktok", /^(tiktok|tiktok[_ -]?ads)$/, /^ttclid$/i],
  ["linkedin", /^(linkedin|linkedin[_ -]?ads)$/, /^li_fat_id$/i],
  ["pinterest", /^(pinterest|pinterest[_ -]?ads)$/, /^epik$/i],
  // Its answers link with chatgpt.com, which is not an ad.
  ["openai", /^(openai|chatgpt|(openai|chatgpt)[_ -]?ads)$/, /^oppref$/i],
  ["snapchat", /^(snapchat|snap|snapchat[_ -]?ads)$/, /^sccid$/i],
  ["reddit", /^(reddit|reddit[_ -]?ads)$/, /^rdt_cid$/i],
];
// Whose site the link names, paid or not. A tag of plain social on an ad still says whose.
export const siteOf = (t: Touch): string | null =>
  PLATFORMS.find(([, s]) => s.test((t.source ?? "").toLowerCase()))?.[0] ?? null;
export function platformOf(t: Touch): string | null {
  const source = (t.source ?? "").toLowerCase();
  const paid = PAID.test((t.medium ?? "").toLowerCase());
  return PLATFORMS.find(([, s, c]) => (t.click && c.test(t.click)) || (paid && s.test(source)))?.[0] ?? null;
}

export const hostOf = (url: string | undefined) => {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
};
// What a visit came by, read off one event's context: the channel, and the campaign its link names.
// by tells one campaign or ad click from the next, and is null for a visit by neither.
type Came = { campaign?: Record<string, string>; page?: { url?: string; search?: string; referrer?: string } };
export function cameBy(
  context: Came | undefined,
  own: ReadonlySet<string> = new Set(),
): { channel: string; campaign: string | null; site: string | null; by: string | null } {
  const page = context?.page;
  const at = `${page?.url ?? ""}${page?.search ?? ""}`;
  const tags = new URLSearchParams(at.slice(at.indexOf("?") + 1).split("#")[0]);
  const c = context?.campaign ?? {
    source: tags.get("utm_source") ?? "",
    medium: tags.get("utm_medium") ?? "",
    name: tags.get("utm_campaign") ?? "",
  };
  const host = hostOf(page?.referrer);
  const touch = {
    source: c["source"] || null,
    medium: c["medium"] || null,
    host: !host || host === hostOf(page?.url) || own.has(host) ? null : host,
    click: CLICK.exec(at)?.[1] ?? null,
  };
  return {
    channel: channelOf(touch),
    campaign: c["name"] || null,
    site: platformOf(touch) ?? siteOf(touch),
    by: [c["source"], c["medium"], c["name"]].filter(Boolean).join("|") || touch.click,
  };
}
