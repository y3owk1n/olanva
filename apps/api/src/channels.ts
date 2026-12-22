// D38: the channel a visit came by, in the words marketers use. From the campaign on the link,
// else the ad click id, else the site it came from.
export type Touch = { source: string | null; medium: string | null; host: string | null; click: string | null };

const SEARCH = /(^|\.)(google|bing|duckduckgo|yahoo|ecosia|baidu|yandex|qwant|startpage|naver|brave)\./;
const SOCIAL = /(^|\.)(facebook|instagram|threads|tiktok|pinterest|reddit|linkedin|youtube|snapchat|twitter|x|t|whatsapp|telegram|discord)(\.|$)/;
const ASSISTANT = /(^|\.)(chatgpt|openai|perplexity|claude|gemini\.google|copilot\.microsoft)(\.|$)/;
const PAID = /^(cpc|ppc|cpm|cpv|paid.*|.*[_-]?paid|display|retargeting|ads?)$/;
const MAIL = /(^|[^a-z])(e-?mail|newsletter)/;

export function channelOf(t: Touch): string {
  const source = (t.source ?? "").toLowerCase();
  const medium = (t.medium ?? "").toLowerCase();
  const host = (t.host ?? "").toLowerCase();
  const social = SOCIAL.test(source) || SOCIAL.test(host) || medium.includes("social");
  if (PAID.test(medium)) return social ? "Paid social" : medium === "display" || medium === "cpm" ? "Display ads" : "Paid search";
  if (MAIL.test(medium) || MAIL.test(source)) return "Email";
  if (medium === "sms" || medium === "whatsapp") return "SMS";
  if (/^affiliates?$/.test(medium)) return "Affiliates";
  // fbclid is on every link out of Facebook, paid or not, so it only says social.
  if (t.click && /^(gclid|gbraid|wbraid|msclkid)$/i.test(t.click)) return "Paid search";
  if (t.click && /^ttclid$/i.test(t.click)) return "Paid social";
  if (social || t.click) return "Social";
  if (ASSISTANT.test(source) || ASSISTANT.test(host)) return "AI assistants";
  if (medium === "organic" || SEARCH.test(host)) return "Search";
  if (source) return "Other campaigns";
  if (host) return "Other sites";
  return "Direct";
}
