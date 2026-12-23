const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const dtf = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

export function ago(at: string | Date | null | undefined): string {
  if (!at) return "never";
  const s = Math.round((new Date(at).getTime() - Date.now()) / 1000);
  const abs = Math.abs(s);
  if (abs < 60) return rtf.format(s, "second");
  if (abs < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (abs < 86_400) return rtf.format(Math.round(s / 3600), "hour");
  return rtf.format(Math.round(s / 86_400), "day");
}

export const when = (at: string | Date) => dtf.format(new Date(at));

const KIND: Record<string, string> = {
  page: "Page view",
  screen: "Screen view",
  identify: "Gave their details",
  group: "Named their company",
  alias: "Changed their id",
};
// The calls a destination rule can key on besides a named event.
export const CALLS: Record<string, string> = {
  page: "Page views",
  screen: "Screen views",
  identify: "Gave their details",
  group: "Named their company",
  alias: "Changed their id",
};
// A rule key in words: a named event as it is, a call by what it is.
export const keyLabel = (k: string) => CALLS[k] ?? k;
// An event Olanva makes itself, when two people turn out to be one (B77).
const MADE: Record<string, string> = { "Profile Merged": "Found to be the same person" };
// A track event by its name, anything else by what kind it is.
export const eventLabel = (e: { type: string; name?: string | null; event?: string }) => {
  if (e.type !== "track") return KIND[e.type] ?? e.type;
  const name = e.event ?? e.name ?? "Track";
  return MADE[name] ?? name;
};
export const count = (n: number) => n.toLocaleString("en");
// Delivered and failed across a destination's paths. The API shows sent under the tool's own word, so delivered is what is left.
const NOT_DELIVERED = ["pending", "retrying", "skipped", "unconfirmed", "dead", "failed"];
export function deliveries(paths: Record<string, { statuses: Record<string, number> }> = {}) {
  let sent = 0;
  let failed = 0;
  for (const p of Object.values(paths))
    for (const [k, n] of Object.entries(p.statuses)) {
      if (k === "dead" || k === "failed") failed += n;
      else if (!NOT_DELIVERED.includes(k)) sent += n;
    }
  return { sent, failed };
}
export const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

// The address to start from: a site visitors can reach before one only its makers can.
export const homeOf = (origins: string[]) => origins.find((o) => o.startsWith("https://")) ?? origins[0];

// "destinations.meta" reads as "Destination meta".
// names are what people called things, by the same path, such as audiences.vip: VIPs.
export function itemLabel(item: string, names: Record<string, string> = {}): string {
  const [section, ...rest] = item.split(".");
  const name = names[item] ?? rest.join(".");
  if (section === "destinations") return `Destination ${name}`;
  if (section === "plan") return name === "*" ? "Events not on your list" : `Event ${name}`;
  if (section === "rules") return `Caught on your site, ${ruleName(name)}`;
  if (section === "audiences") return `Audience ${name}`;
  if (section === "rollups") return `Details of ${name} audiences can use`;
  if (section === "traitQueries") return `From your warehouse, ${name}`;
  return section === "consent" ? "Consent settings" : "How people are recognised";
}

// The API's words for how a delivery went, in a marketer's.
const STATUS: Record<string, string> = {
  dead: "failed",
  skipped: "held back",
  pending: "on the way",
  retrying: "trying again",
};
export const statusWord = (label: string) => STATUS[label] ?? label;
// Why something was held back, as it reads after because.
export const heldBecause = (why: string) =>
  why.replace(
    /^consent not granted for (.+)$/,
    (_, p: string) =>
      `the visitor hadn't said yes to ${p
        .split(/, ?/)
        .map((x) => purposeLabel(x).toLowerCase())
        .join(" and ")}`,
  );
// A file's source as people know it.
export const sourceName = (s: string) =>
  s === "csv-import"
    ? "A file"
    : s === "marked-leads"
      ? "Leads you marked"
      : s.startsWith("ad-costs-")
        ? "Ad costs you added"
        : s;
// A status as it heads a badge or a legend: Sent, Failed.
export const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// A consent purpose as people read it, such as support_chat: Support chat.
export function purposeLabel(p: string): string {
  const words = p.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// Read back as words, such as add-to-cart: Add to cart.
export const ruleName = (id: string) => id.replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase());
