import type { z } from "zod";

// The source connector contract (D27), the mirror of a destination module.

// A webhook request as the vendor sent it. raw is the bytes signatures cover, body their text.
export type Hook = { header(name: string): string | undefined; raw: Buffer; body: string };

// An event a connector makes. dedupKey gives its id, so a vendor's retry or a second read of the
// same change is the same event (D8). A key is the source's own unless shared says the site's own
// event uses it too (an order id, B181), when the two are one event. A CRM's own ids go in
// context.externalIds (D13). consent: purposes a record field grants or denies, with when that
// field changed (B59, D31).
export type SourceEvent = {
  type: "track" | "identify";
  event?: string;
  dedupKey: string;
  shared?: boolean;
  consent?: { purpose: string; granted: boolean; at: string }[];
  timestamp?: string;
  userId?: string;
  traits?: Record<string, unknown>;
  properties?: Record<string, unknown>;
  context?: Record<string, unknown>;
};

// ignored: a signed record this connector does not read (a topic not mapped), answered 2xx.
// rejected: a record it should read but cannot, counted with its reason (B189). A reason is fixed
// text, never data from the record, since reasons are counted by their text.
export type Mapped = { events: SourceEvent[] } | { ignored: string } | { rejected: string };

export type SourceModule<S = Record<string, unknown>> = {
  name: string;
  title: string;
  kind: "webhook";
  settings: z.ZodType<S>;
  // Setting keys that hold credentials, kept in a connection (D19, D32).
  secrets: readonly string[];
  // Where in the vendor's own screens each setting comes from.
  guide?: readonly string[];
  // Undefined when the request is the vendor's, else why not (B180).
  verify(hook: Hook, settings: S, secrets: Record<string, string>, now: Date): string | undefined;
  // Pure: the events one webhook request becomes.
  hook(hook: Hook, settings: S): Mapped;
};

export function defineSource<S>(m: SourceModule<S>): SourceModule<S> {
  return m;
}

// A value at a dotted path, as "customer.email".
export function at(value: unknown, path: string): unknown {
  let v = value;
  for (const k of path.split(".")) v = v !== null && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
  return v;
}

// JSON with integers too long for a number (Shopify's ids pass 2^53) read as text.
export function lossless(text: string): unknown {
  return JSON.parse(text.replace(/([:,[]\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"'));
}

export const text = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : typeof v === "number" ? String(v) : undefined);
