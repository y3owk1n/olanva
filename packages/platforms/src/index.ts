// The ad platforms Olanva knows, and all it knows of each (D72). Everything that has to tell one from another
// reads it here, so a new one is a line here and its own folder in integrations/.

// What a click id on a link says. "ad" is only ever on that platform's paid ads. "theirs" says whose link it was
// and not that it was paid. "social" is on every link out of the place, so it says no more than social.
type Says = "ad" | "theirs" | "social";
export type Click = {
  id: string;
  says: Says;
  // Where it comes from, when a platform has several.
  from?: string;
  // Teams keep it beside a lead, so an uploaded list may have it (B264).
  kept?: true;
  // Never on a link. A tool tells of it instead.
  told?: true;
};
export type AdPlatform = {
  // Kept with costs and sales, so it never changes.
  id: string;
  name: string;
  // Its ads, by the name of the place they are run from.
  ads: string;
  channel: "Paid search" | "Paid social";
  // What people and tools write as utm_source for it.
  source: RegExp;
  clicks: Click[];
  // What a link of one of its ads is tagged with.
  link: { source: string; medium: string };
  // Where in its own screens that goes for every ad, with the campaign filled in by it. No tag when it writes its own.
  tag: { where: string; campaign: string | null };
  // For one whose costs are read by ad (B382): how a link says which ad it is, what it calls the thing ads are in,
  // and what to know before a running ad's link is changed.
  each?: { ad: string; group: string; careful?: string };
};

const known: AdPlatform[] = [
  {
    id: "google",
    name: "Google",
    ads: "Google Ads",
    channel: "Paid search",
    source: /^(google|youtube|gads|adwords|google[_ -]?ads)$/,
    clicks: [
      { id: "gclid", says: "ad", kept: true },
      { id: "gbraid", says: "ad", kept: true, from: "iOS app" },
      { id: "wbraid", says: "ad", kept: true, from: "iOS web" },
    ],
    link: { source: "google", medium: "cpc" },
    tag: { where: "In Account settings, under Tracking, Final URL suffix", campaign: "{campaignid}" },
    each: { ad: "{creative}", group: "ad group" },
  },
  {
    id: "meta",
    name: "Meta",
    ads: "Meta",
    channel: "Paid social",
    source: /^(facebook|fb|instagram|ig|meta|an|messenger|threads|facebook[_ -]?ads|meta[_ -]?ads)$/,
    clicks: [
      { id: "fbclid", says: "social" },
      { id: "fbc", says: "social", told: true },
      { id: "ctwa_clid", says: "ad", told: true, from: "WhatsApp" },
    ],
    link: { source: "facebook", medium: "paid_social" },
    tag: { where: "In each ad, under Tracking, URL parameters", campaign: "{{campaign.name}}" },
    each: {
      ad: "{{ad.id}}",
      group: "ad set",
      careful: "Start with new ads, as a change to a running one can make Meta start learning it again.",
    },
  },
  {
    id: "linkedin",
    name: "LinkedIn",
    ads: "LinkedIn",
    channel: "Paid social",
    source: /^(linkedin|linkedin[_ -]?ads)$/,
    clicks: [{ id: "li_fat_id", says: "theirs", kept: true }],
    link: { source: "linkedin", medium: "paid_social" },
    tag: { where: "In each campaign, under URL parameters", campaign: "{{CAMPAIGN_NAME}}" },
  },
  {
    id: "tiktok",
    name: "TikTok",
    ads: "TikTok",
    channel: "Paid social",
    source: /^(tiktok|tiktok[_ -]?ads)$/,
    clicks: [{ id: "ttclid", says: "ad", kept: true }],
    link: { source: "tiktok", medium: "paid_social" },
    tag: { where: "In each ad, under URL, Build URL parameters", campaign: "__CAMPAIGN_NAME__" },
  },
  {
    id: "microsoft",
    name: "Microsoft",
    ads: "Microsoft Ads",
    channel: "Paid search",
    source: /^(bing|microsoft|msn|bing[_ -]?ads)$/,
    clicks: [{ id: "msclkid", says: "ad", kept: true }],
    link: { source: "bing", medium: "cpc" },
    tag: { where: "In Account settings, turn on auto-tagging with UTM tags", campaign: null },
  },
  {
    id: "pinterest",
    name: "Pinterest",
    ads: "Pinterest",
    channel: "Paid social",
    source: /^(pinterest|pinterest[_ -]?ads)$/,
    clicks: [{ id: "epik", says: "theirs" }],
    link: { source: "pinterest", medium: "paid_social" },
    tag: { where: "At the end of each ad's destination link", campaign: "{campaignname}" },
  },
  {
    id: "snapchat",
    name: "Snapchat",
    ads: "Snapchat",
    channel: "Paid social",
    source: /^(snapchat|snap|snapchat[_ -]?ads)$/,
    clicks: [{ id: "ScCid", says: "theirs" }],
    link: { source: "snapchat", medium: "paid_social" },
    tag: { where: "At the end of each ad's website address", campaign: "{{campaign.name}}" },
  },
  {
    id: "reddit",
    name: "Reddit",
    ads: "Reddit",
    channel: "Paid social",
    source: /^(reddit|reddit[_ -]?ads)$/,
    clicks: [{ id: "rdt_cid", says: "ad" }],
    link: { source: "reddit", medium: "paid_social" },
    tag: { where: "In each ad, under URL parameters", campaign: "{{CAMPAIGN_ID}}" },
  },
  {
    // Its answers link with chatgpt.com, which is not an ad.
    id: "openai",
    name: "ChatGPT",
    ads: "ChatGPT Ads",
    channel: "Paid search",
    source: /^(openai|chatgpt|(openai|chatgpt)[_ -]?ads)$/,
    clicks: [{ id: "oppref", says: "ad", kept: true }],
    link: { source: "openai", medium: "paid" },
    tag: { where: "In each campaign, in the landing page's query string", campaign: "{campaign_id}" },
  },
];
export const adPlatforms: readonly AdPlatform[] = known;

export type KnownClick = Click & { platform: AdPlatform };
const clicks: KnownClick[] = known.flatMap((platform) => platform.clicks.map((c) => ({ ...c, platform })));
const byClick = new Map(clicks.map((c) => [c.id.toLowerCase(), c]));
export const adPlatform = (id: string): AdPlatform | undefined => known.find((p) => p.id === id);
export const clickOf = (id: string): KnownClick | undefined => byClick.get(id.toLowerCase());
// The ones that come on a link, by what they are called there (B10).
export const clickParams: readonly string[] = clicks.filter((c) => !c.told).map((c) => c.id);
// The ones an uploaded list of sales may have (B264).
export const keptClicks: readonly KnownClick[] = clicks.filter((c) => c.kept);

const ON_LINK = new RegExp(`[?&](${clickParams.join("|")})=`);
// The click id an address came with.
export const clickIn = (address: string): string | null => ON_LINK.exec(address)?.[1] ?? null;
// What a click is called to a person, such as Google Ads click.
export const clickName = (id: string): string | undefined => {
  const c = clickOf(id);
  return c && (c.told && c.from ? `${c.from} ad click` : `${c.platform.ads} click`);
};
