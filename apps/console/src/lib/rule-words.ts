import { money } from "@/lib/insights";
import type { AudienceRule } from "@/lib/api";

// An audience's rule as a sentence a marketer would say. After the first part a negative joins
// with "but", and a window already said isn't said again.

type Verb = { did: string; not: string };
const VERB: Record<string, Verb> = {
  "Product Viewed": { did: "looked at a product", not: "didn't look at a product" },
  "Product Added": { did: "added to cart", not: "didn't add to cart" },
  "Checkout Started": { did: "started checkout", not: "didn't start checkout" },
  "Order Completed": { did: "bought", not: "didn't buy" },
  "Order Refunded": { did: "got a refund", not: "didn't get a refund" },
  "Signed Up": { did: "signed up", not: "didn't sign up" },
  "Lead Created": { did: "became a lead", not: "didn't become a lead" },
  "Lead Qualified": { did: "were qualified", not: "weren't qualified" },
  "Lead Converted": { did: "were qualified", not: "weren't qualified" },
  "Deal Won": { did: "became a customer", not: "didn't become a customer" },
  "Subscription Started": { did: "subscribed", not: "didn't subscribe" },
  "Trial Started": { did: "started a trial", not: "didn't start a trial" },
};
const verb = (event: string): Verb => VERB[event] ?? { did: `did ${event}`, not: `didn't do ${event}` };
const PAID = new Set(["Order Completed", "Deal Won"]);

export const traitName = (t: string) => {
  const utm = /^(first|last)_utm_(\w+)$/.exec(t);
  if (utm) return `${utm[1]} visit's ${utm[2]}`;
  return t
    .replace(/^group\./, "company ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_.]/g, " ")
    .toLowerCase();
};
export const traitValue = (v: unknown) =>
  v === true || v === "true" ? "yes" : v === false || v === "false" ? "no" : String(v);

const TRAIT: Record<string, [is: string, not: string]> = {
  equals: ["is", "isn't"],
  in: ["is one of", "isn't one of"],
  contains: ["contains", "doesn't contain"],
  gt: ["is more than", "isn't more than"],
  gte: ["is at least", "isn't at least"],
  lt: ["is less than", "isn't less than"],
  lte: ["is at most", "isn't at most"],
  before: ["is before", "isn't before"],
  after: ["is after", "isn't after"],
};
const window = (days: number) => (days === 1 ? "in the last day" : `in the last ${days} days`);
const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);

type Said = { text: string; negative: boolean; event?: string; days?: number };

function say(
  rule: AudienceRule,
  names: Record<string, string>,
  reports: string | null,
  not: boolean,
  before: Said | undefined,
): Said {
  if ("not" in rule) return say(rule.not, names, reports, !not, before);
  if ("all" in rule || "any" in rule)
    return { text: `${not ? "not " : ""}(${sentence(rule, names, reports)})`, negative: not };
  if ("audience" in rule)
    return { text: `${not ? "aren't" : "are"} in ${names[rule.audience] ?? rule.audience}`, negative: not };
  if ("trait" in rule) {
    const name = traitName(rule.trait);
    if (rule.op === "exists") return { text: `have ${not ? "no " : "a "}${name}`, negative: not };
    if (rule.op === "withinDays")
      return { text: `${name} ${not ? "isn't" : "is"} ${window(rule.days ?? 0)}`, negative: not };
    if (rule.op === "olderThanDays")
      return { text: `${name} ${not ? "isn't" : "is"} more than ${rule.days} days ago`, negative: not };
    const v = Array.isArray(rule.value)
      ? new Intl.ListFormat("en", { type: "disjunction" }).format(rule.value.map(traitValue))
      : traitValue(rule.value);
    return { text: `${name} ${TRAIT[rule.op]?.[not ? 1 : 0] ?? rule.op} ${v}`, negative: not };
  }
  const { event, days } = rule;
  const where = Object.entries(rule.where ?? {})
    .map(([k, v]) => ` where ${traitName(k)} is ${traitValue(v)}`)
    .join("");
  // The same thing, sooner: "bought in the last 90 days, but not in the last 30".
  if (
    not &&
    before?.event === event &&
    !before.negative &&
    before.days !== days &&
    !where &&
    !rule.count &&
    !rule.valueSum
  )
    return { text: `not ${window(days)}`, negative: true, event, days };
  const when = before?.days === days ? "" : ` ${window(days)}`;
  const v = verb(event);
  let text: string;
  if (rule.valueSum)
    text = PAID.has(event)
      ? `${not ? "didn't spend" : "spent"} over ${money(rule.valueSum.over, rule.valueSum.currency ?? reports)}${where}`
      : `${not ? v.not : v.did}${where} worth over ${money(rule.valueSum.over, rule.valueSum.currency ?? reports)} in all`;
  else if (rule.count)
    text = `${not ? v.not : v.did}${where} ${"atLeast" in rule.count ? `${times(rule.count.atLeast)}${rule.count.atLeast > 1 ? " or more" : ""}` : `${times(rule.count.atMost)} at most`}`;
  else text = `${not ? v.not : v.did}${where}`;
  return { text: text + when, negative: not, event, days };
}

function sentence(rule: AudienceRule, names: Record<string, string>, reports: string | null): string {
  if (!("all" in rule) && !("any" in rule)) return say(rule, names, reports, false, undefined).text;
  const any = "any" in rule;
  let before: Said | undefined;
  return (any ? rule.any : rule.all).reduce((out, part, i) => {
    const said = say(part, names, reports, false, any ? undefined : before);
    const joined =
      i === 0
        ? said.text
        : `${out}${any ? ", or " : said.negative && !before?.negative ? ", but " : ", and "}${said.text}`;
    before = said;
    return joined;
  }, "");
}

// reports: what the workspace reports in, which an amount with no currency of its own is counted in (D39).
export function ruleInWords(rule: AudienceRule, names: Record<string, string>, reports: string | null): string {
  const s = sentence(rule, names, reports);
  return s.charAt(0).toUpperCase() + s.slice(1);
}
