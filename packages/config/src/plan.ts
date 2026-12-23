import { z } from "zod";
import { DEFAULT_PII_PATHS } from "@olanva/spec";
import type { Config, PlanEntry } from "./schema.js";

// One broken rule. rule is stable across events (array indexes folded), so violations count by it (B63).
export type Violation = { rule: string; message: string };
export type Verdict = { action: "pass" | "flag" | "block"; violations: Violation[] };
type Checked = { type: string; event?: string | undefined; properties?: Record<string, unknown> | undefined };

const PASS: Verdict = { action: "pass", violations: [] };
// Compiled once per plan entry. Entries are stable for a cached config version.
const compiled = new WeakMap<PlanEntry, z.ZodType>();

function validator(entry: PlanEntry, schema: NonNullable<PlanEntry["properties"]>): z.ZodType {
  let v = compiled.get(entry);
  if (!v) {
    v = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
    compiled.set(entry, v);
  }
  return v;
}

// D15: a track event checked against the plan. Other types have no name to plan (B61).
export function check(plan: Config["plan"], e: Checked): Verdict {
  if (e.type !== "track" || e.event === undefined) return PASS;
  const entry = plan[e.event];
  if (!entry) {
    const unplanned = plan["*"]?.unplanned ?? "allow";
    return unplanned === "allow"
      ? PASS
      : { action: unplanned, violations: [{ rule: "unplanned", message: `${e.event} is not in the tracking plan` }] };
  }
  if (!entry.properties) return PASS;
  const r = validator(entry, entry.properties).safeParse(e.properties ?? {});
  if (r.success) return PASS;
  const seen = new Map<string, Violation>();
  for (const i of r.error.issues) {
    const path = ["properties", ...i.path.map((p) => (typeof p === "number" ? "[]" : String(p)))].join(".");
    const rule = `${path} ${i.code}`;
    if (!seen.has(rule)) seen.set(rule, { rule, message: plain(i) });
  }
  return { action: entry.onViolation ?? "flag", violations: [...seen.values()] };
}

const KIND: Record<string, string> = {
  number: "a number",
  int: "a whole number",
  string: "text",
  boolean: "true or false",
  object: "a group of fields",
  array: "a list",
  null: "empty",
};

// A broken rule in a marketer's words. One rule covers a wrong type and a missing value alike,
// so the message reads right for both.
function plain(i: z.core.$ZodIssue): string {
  const name = i.path.map(String).join(".") || "The properties";
  switch (i.code) {
    case "invalid_type":
      return `${name} should be ${KIND[i.expected] ?? i.expected}`;
    case "invalid_value":
      return `${name} should be one of ${i.values.map(String).join(", ")}`;
    case "too_small":
      return i.origin === "string"
        ? `${name} should be at least ${i.minimum} characters`
        : i.origin === "array"
          ? `${name} should have at least ${i.minimum} items`
          : `${name} should be at least ${i.minimum}`;
    case "too_big":
      return i.origin === "string"
        ? `${name} should be at most ${i.maximum} characters`
        : i.origin === "array"
          ? `${name} should have at most ${i.maximum} items`
          : `${name} should be at most ${i.maximum}`;
    case "invalid_format":
      return `${name} should be ${i.format === "email" ? "an email address" : `a valid ${i.format}`}`;
    case "unrecognized_keys":
      return `${i.keys.join(", ")} ${i.keys.length === 1 ? "is" : "are"} not planned for this event`;
    default:
      return `${name}: ${i.message}`;
  }
}

// A schema the collector can run, or why not. Checked when a draft is saved.
export function schemaIssue(schema: unknown): string | undefined {
  try {
    z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

// The raw log paths kept encrypted for an event: the defaults and what the plan marks (B93).
export function personalPaths(plan: Config["plan"], e: { type: string; event?: string | undefined }): string[] {
  const named = e.type === "track" && e.event ? (plan[e.event]?.personal ?? []) : [];
  return [...new Set([...DEFAULT_PII_PATHS, ...(plan["*"]?.personal ?? []), ...named])];
}
