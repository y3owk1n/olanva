import type { AudienceRule, TraitOp } from "@/lib/api";

export const KEY = /^[a-z][a-z0-9_-]{0,62}$/;

export const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "")
    .slice(0, 63);

export const MEASURES = {
  once: "at least once",
  atLeast: "at least",
  atMost: "at most",
  valueOver: "with a total value over",
} as const;

export const TRAIT_OPS: Record<TraitOp, string> = {
  equals: "is",
  in: "is one of",
  contains: "contains",
  exists: "is set",
  gt: "is more than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  before: "is before the date",
  after: "is after the date",
  withinDays: "is within the last days",
  olderThanDays: "is more days ago than",
};

// One line of the builder. A rule of lines, all or any of them, each of which may be negated.
export type Line =
  | {
      kind: "event";
      not: boolean;
      event: string;
      measure: keyof typeof MEASURES;
      n: string;
      currency?: string;
      days: string;
      prop: string;
      value: string;
    }
  | { kind: "trait"; not: boolean; trait: string; op: TraitOp; value: string }
  | { kind: "audience"; not: boolean; audience: string };

export const blankEvent = {
  kind: "event",
  not: false,
  event: "",
  measure: "once",
  n: "1",
  days: "30",
  prop: "",
  value: "",
} satisfies Line;

export const blank = (kind: Line["kind"]): Line =>
  kind === "event"
    ? blankEvent
    : kind === "trait"
      ? { kind, not: false, trait: "", op: "equals", value: "" }
      : { kind, not: false, audience: "" };

function leaf(l: Line): AudienceRule {
  if (l.kind === "audience") return { audience: l.audience };
  if (l.kind === "trait") {
    const v = l.value.trim();
    const { trait, op } = l;
    switch (op) {
      case "exists":
        return { trait, op };
      case "withinDays":
      case "olderThanDays":
        return { trait, op, days: Number(v) };
      case "gt":
      case "gte":
      case "lt":
      case "lte":
        return { trait, op, value: Number(v) };
      case "in": {
        const value = v
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);
        return { trait, op, value };
      }
      default:
        return { trait, op, value: v };
    }
  }
  return {
    event: l.event,
    days: Number(l.days),
    ...(l.measure === "atLeast"
      ? { count: { atLeast: Number(l.n) } }
      : l.measure === "atMost"
        ? { count: { atMost: Number(l.n) } }
        : {}),
    ...(l.measure === "valueOver"
      ? { valueSum: { over: Number(l.n), ...(l.currency && { currency: l.currency }) } }
      : {}),
    ...(l.prop && l.value ? { where: { [l.prop]: l.value } } : {}),
  };
}

export const toRule = (match: "all" | "any", lines: Line[]): AudienceRule => {
  const parts = lines.map((l) => (l.not ? { not: leaf(l) } : leaf(l)));
  return match === "all" ? { all: parts } : { any: parts };
};

// A rule the builder can show as lines again, or null for one written by hand.
export function toLines(rule: AudienceRule): { match: "all" | "any"; lines: Line[] } | null {
  const parts = "all" in rule ? rule.all : "any" in rule ? rule.any : [rule];
  const lines: Line[] = [];
  for (const p of parts) {
    const not = "not" in p;
    const x = "not" in p ? p.not : p;
    if ("all" in x || "any" in x || "not" in x) return null;
    if ("audience" in x) lines.push({ kind: "audience", not, audience: x.audience });
    else if ("trait" in x)
      lines.push({
        kind: "trait",
        not,
        trait: x.trait,
        op: x.op,
        value: "days" in x ? String(x.days) : "value" in x ? [x.value].flat().join(", ") : "",
      });
    else {
      const [prop, value] = Object.entries(x.where ?? {})[0] ?? ["", ""];
      const measure = x.valueSum
        ? "valueOver"
        : x.count && "atLeast" in x.count
          ? "atLeast"
          : x.count
            ? "atMost"
            : "once";
      const n = x.valueSum ? x.valueSum.over : x.count ? ("atLeast" in x.count ? x.count.atLeast : x.count.atMost) : 1;
      lines.push({
        kind: "event",
        not,
        event: x.event,
        measure,
        n: String(n),
        ...(x.valueSum?.currency && { currency: x.valueSum.currency }),
        days: String(x.days),
        prop,
        value,
      });
    }
  }
  return { match: "any" in rule ? "any" : "all", lines };
}
