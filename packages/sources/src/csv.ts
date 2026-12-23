import { createHash } from "node:crypto";
import { z } from "zod";
import type { SourceEvent } from "@olanva/plugin-kit";
import { amountOf, dayOrderOf, decimalOf, momentOf, type DayOrder } from "./reading.js";

// B188: a CSV file mapped to people or events. Every row becomes one event, as a connector's would.

// RFC 4180: commas, quoted fields with doubled quotes, CRLF or LF. A BOM is dropped.
export function parseCsv(text: string, comma = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') ((field += '"'), i++);
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === comma) (row.push(field), (field = ""));
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      (row.push(field), rows.push(row), (row = []), (field = ""));
    } else field += c;
  }
  if (field !== "" || row.length) (row.push(field), rows.push(row));
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}

const NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
export const CLICKS = ["gclid", "gbraid", "wbraid", "msclkid", "ttclid", "li_fat_id", "oppref"] as const;
// What a column becomes. Names after a dot: trait.plan, property.total, externalId.crm_id, consent.marketing.
export const target = z.union([
  z.enum([
    "skip",
    "id",
    "email",
    "phone",
    "userId",
    "anonymousId",
    "timestamp",
    "event",
    "consentAt",
    "amount",
    "currency",
  ]),
  // The ad click a team kept next to its lead (B264).
  z.enum(CLICKS.map((c) => `click.${c}` as const)),
  z.string().regex(/^(trait|property|externalId|consent)\.[A-Za-z][A-Za-z0-9_]{0,63}$/),
]);

export const BASES = ["contract", "legitimate_interest", "consent_elsewhere"] as const;

export const importSpec = z
  .object({
    source: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{0,62}$/)
      .default("csv-import"),
    type: z.enum(["identify", "track"]),
    event: z.string().min(1).max(200).optional(),
    columns: z.record(z.string(), target),
    // Where sales made off the site happened, and the money they were in when no column says (B264).
    offline: z.enum(["store", "phone", "other"]).optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/, "a three letter currency, such as USD")
      .optional(),
    // Whether 03/04/2026 is 3 April or March 4, when the file itself can't say (B270).
    dates: z.enum(["dmy", "mdy"]).optional(),
    // A declared basis, for files with no consent column (B59).
    basis: z.object({ kind: z.enum(BASES), purposes: z.array(z.string().regex(NAME)).min(1) }).optional(),
  })
  .superRefine((s, ctx) => {
    const t = Object.values(s.columns);
    if (!t.some((x) => x.startsWith("consent.")) && !s.basis)
      ctx.addIssue({
        code: "custom",
        path: ["basis"],
        message: "Name a consent column or declare the basis these people are contacted on",
      });
    if (
      !t.some(
        (x) =>
          ["email", "phone", "userId", "anonymousId"].includes(x) ||
          x.startsWith("externalId.") ||
          x.startsWith("click.") ||
          (s.event === "Order Refunded" && x === "property.order_id"),
      )
    )
      ctx.addIssue({
        code: "custom",
        path: ["columns"],
        message: "Map a column to an email, phone, user id, anonymous id or external id, so each row names a person",
      });
    if (s.type === "track" && !s.event && !t.includes("event"))
      ctx.addIssue({ code: "custom", path: ["event"], message: "Name the event, or map a column to the event name" });
  });
export type ImportSpec = z.infer<typeof importSpec>;

// Consent with no date of its own never outdates a choice made elsewhere (D31).
const UNDATED = new Date(0).toISOString();
const YES = new Set(["yes", "y", "true", "1", "granted", "opted in"]);
const NO = new Set(["no", "n", "false", "0", "denied", "opted out"]);

export type RowIssue = { column?: string; message: string };

// How this file writes amounts and dates, by column, and a date only a person can settle.
export type Reading = { decimal: Record<string, "." | ",">; order: Record<string, DayOrder | undefined>; ask?: string };
export function readingOf(
  header: string[],
  rows: string[][],
  columns: Record<string, string>,
  dates?: DayOrder,
): Reading {
  const out: Reading = { decimal: {}, order: {} };
  header.forEach((c, i) => {
    const values = () => rows.map((r) => r[i] ?? "");
    if (columns[c] === "amount") out.decimal[c] = decimalOf(values());
    if (["timestamp", "consentAt"].includes(columns[c] ?? "")) {
      const { order, ask } = dayOrderOf(values());
      out.order[c] = order ?? dates;
      if (ask && !out.order[c]) out.ask ??= ask;
    }
  });
  return out;
}

export function rowEvent(
  header: string[],
  row: string[],
  spec: ImportSpec,
  reading: Reading = readingOf(header, [row], spec.columns, spec.dates),
): { event?: SourceEvent; issues: RowIssue[] } {
  const issues: RowIssue[] = [];
  const traits: Record<string, string> = {};
  const properties: Record<string, string | number> = {};
  const externalIds: { type: string; id: string }[] = [];
  const consent: { purpose: string; granted: boolean }[] = [];
  const clickIds: Record<string, string> = {};
  const e: Partial<SourceEvent> = {};
  let id: string | undefined;
  let consentAt: string | undefined;
  const time = (column: string, v: string) => {
    const at = momentOf(v, reading.order[column]);
    if (!at) issues.push({ column, message: `${JSON.stringify(v)} is not a date and time` });
    return at?.toISOString();
  };
  header.forEach((column, i) => {
    const to = spec.columns[column] ?? "skip";
    const v = (row[i] ?? "").trim();
    if (to === "skip" || v === "") return;
    const [kind, name] = to.split(".") as [string, string | undefined];
    if (to === "id") id = v;
    else if (to === "email" || to === "phone") traits[to] = v;
    else if (to === "userId") e.userId = v;
    else if (to === "anonymousId") e.anonymousId = v;
    else if (to === "timestamp") {
      const at = time(column, v);
      if (at) e.timestamp = at;
    } else if (to === "event") e.event = v;
    else if (to === "amount") {
      const n = amountOf(v, reading.decimal[column]);
      if (n === undefined) issues.push({ column, message: `${JSON.stringify(v)} is not an amount` });
      else properties["value"] = n;
    } else if (to === "currency") {
      if (/^[A-Za-z]{3}$/.test(v)) properties["currency"] = v.toUpperCase();
      else issues.push({ column, message: `${JSON.stringify(v)} is not a currency, such as USD` });
    } else if (kind === "click") clickIds[name!] = v;
    else if (to === "consentAt") consentAt = time(column, v);
    else if (kind === "trait") traits[name!] = v;
    // A plain number is a number. Leading zeros stay text, as in a postcode.
    // An order's id is a name, even one made of digits.
    else if (to === "property.order_id") properties["order_id"] = v;
    else if (kind === "property") properties[name!] = /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(v) ? Number(v) : v;
    else if (kind === "externalId") externalIds.push({ type: name!.toLowerCase(), id: v });
    else if (kind === "consent") {
      const answer = v.toLowerCase();
      if (YES.has(answer) || NO.has(answer)) consent.push({ purpose: name!, granted: YES.has(answer) });
      else issues.push({ column, message: `${JSON.stringify(v)} is not a yes or no` });
    }
  });
  if (traits["email"] && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(traits["email"]))
    issues.push({
      column: Object.keys(spec.columns).find((c) => spec.columns[c] === "email")!,
      message: `${JSON.stringify(traits["email"])} is not an email address`,
    });
  const at = consentAt ?? UNDATED;
  const choices = spec.basis
    ? spec.basis.purposes.map((purpose) => ({ purpose, granted: true, at }))
    : consent.map((c) => ({ ...c, at }));
  const named =
    traits["email"] ||
    traits["phone"] ||
    e.userId ||
    e.anonymousId ||
    externalIds.length ||
    Object.keys(clickIds).length ||
    (spec.event === "Order Refunded" && properties["order_id"]);
  if (properties["value"] !== undefined && spec.currency) properties["currency"] ??= spec.currency;
  if (spec.offline && id) properties["order_id"] ??= id;
  if (!named) issues.push({ message: "this row names no person" });
  if (issues.length) return { issues };
  const dedupKey = id ?? createHash("sha256").update(JSON.stringify(row)).digest("hex").slice(0, 32);
  const context = {
    ...(externalIds.length && { externalIds }),
    ...(Object.keys(clickIds).length && { clickIds }),
    ...(spec.offline && { offline: spec.offline }),
  };
  const event: SourceEvent =
    spec.type === "identify"
      ? { type: "identify", dedupKey, ...e, traits, ...(Object.keys(context).length && { context }) }
      : {
          type: "track",
          dedupKey,
          ...e,
          event: e.event ?? spec.event!,
          properties,
          context: { ...context, ...(Object.keys(traits).length && { traits }) },
        };
  if (choices.length) event.consent = choices;
  return { event, issues };
}
