import { createHash } from "node:crypto";
import { z } from "zod";
import {
  defineDestination,
  resultFromResponse,
  type Audience,
  type DestinationModule,
  type ErasedId,
  type Erasure,
  type Result,
  type RoutedEvent,
  type SendContext,
} from "./destination.js";

// D29: a tracked event as an engagement tool takes it. The person's email, phone and user id
// come from the event, else from its profile, which delivery fills in (match.profile).
export type PersonEvent = {
  id: string;
  name: string;
  at: string;
  properties: Record<string, unknown>;
  email?: string;
  phone?: string;
  userId?: string;
};

export function personEvent(e: RoutedEvent): PersonEvent | null {
  if (e.type !== "track" || !e.event) return null;
  const ctx = (e["context"] ?? {}) as Record<string, any>;
  const traits = { ...ctx["traits"], ...(e["traits"] as object | undefined) } as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const email = text(traits["email"])?.toLowerCase();
  const phone = text(traits["phone"]);
  const userId =
    text(e["userId"]) ??
    text((ctx["externalIds"] as { type: string; id: string }[] | undefined)?.find((x) => x.type === "user_id")?.id);
  const at = new Date(String(e["timestamp"] ?? e["receivedAt"] ?? ""));
  return {
    id: e.messageId,
    name: e.event,
    at: Number.isNaN(at.getTime()) ? new Date().toISOString() : at.toISOString(),
    properties: (e["properties"] as Record<string, unknown> | undefined) ?? {},
    ...(email && { email }),
    ...(phone && { phone }),
    ...(userId && { userId }),
  };
}

// An event name as a tool that takes only letters, digits, _ and - wants it: Order Completed is order_completed.
export const slug = (name: string, max: number) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, max);

// One request per payload, in order, each read the standard way (B31 to B33). One that isn't answered
// keeps what those before it were told, and the rest wait, so nothing already taken is sent twice.
export async function oneByOne(
  payloads: unknown[],
  ctx: SendContext,
  request: (p: any) => Promise<Response | Result>,
): Promise<Result[]> {
  const out: Result[] = [];
  for (const p of payloads) {
    let r: Result;
    try {
      const a = await request(p);
      r = a instanceof Response ? await resultFromResponse(a, ctx.now) : a;
    } catch (err) {
      r = {
        ok: false,
        retryable: true,
        error: { message: `no answer: ${err instanceof Error ? err.message : String(err)}` },
      };
    }
    out.push(r);
    const stop = !r.ok && (r.retryAfter || r.error.status === undefined || r.error.status === 429);
    if (stop) return [...out, ...payloads.slice(out.length).map((): Result => ({ ...r }))];
  }
  return out;
}

type Def<S> = {
  name: string;
  title: string;
  settings: z.ZodType<S>;
  secrets: readonly string[];
  guide?: readonly string[];
  audience: Audience<S>;
  check(settings: S, ctx: SendContext): Promise<{ ok: boolean; message: string; field?: string }>;
  // An engagement tool (D29) messages people, so it is "messaging" and deletes them on an erasure.
  category?: "ads" | "messaging";
  erase?(ids: ErasedId[], settings: S, ctx: SendContext): Promise<Erasure>;
  // The events the destination names, sent to the person in the tool (D29, B213). skip says why
  // an event cannot go, such as no email, else map makes its payload.
  events?: {
    batchSize: number;
    lanes?: number;
    skip(e: PersonEvent, settings: S): string | undefined;
    map(e: PersonEvent, settings: S): unknown;
    send(payloads: unknown[], settings: S, ctx: SendContext): Promise<Result[]>;
  };
};

// An audience destination: no rules, only audiences synced to it (D25, D29), and for an engagement
// tool the events its destination names. It needs marketing by default. An ad one is protected
// under approvals (D23).
export function defineAudience<S>({ events, ...d }: Def<S>): DestinationModule<S> {
  return defineDestination<S>({
    ...d,
    category: d.category ?? "ads",
    defaultPath: "server",
    purposes: ["marketing"],
    map: (e, s) => {
      const p = events && personEvent(e);
      return p ? events!.map(p, s) : null;
    },
    ...(events && {
      skip: (e: RoutedEvent, s: S) => {
        const p = personEvent(e);
        return p ? events.skip(p, s) : "only tracked events go to an engagement tool";
      },
      server: { batchSize: events.batchSize, ...(events.lanes && { lanes: events.lanes }), send: events.send },
      match: { clickIds: [], cookies: [], profile: { ids: ["email", "phone", "user_id"] } },
    }),
    validate: () => [],
    maxEventAgeMs: Number.POSITIVE_INFINITY,
    async check(s, ctx) {
      try {
        return await d.check(s, ctx);
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },
  });
}

// An engagement tool's setting: the traits set on each person it holds (B190).
export const traitsSetting = z
  .array(z.string().trim().min(1).max(100))
  .max(50)
  .default([])
  .meta({ title: "Traits", description: "Traits to set on each person, such as first_name or plan. Comma separated." });

// The traits a tool may take: none of the names it keeps for subscription or identity, so a
// trait never subscribes anyone (D29).
export function allowed(
  traits: Record<string, unknown> | undefined,
  reserved: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(Object.entries(traits ?? {}).filter(([k]) => !reserved.includes(k.toLowerCase())));
}

// The true or false attribute an audience sets where a tool has no lists: its name, readable in
// the tool's own segment filter, and short.
export function flag(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 40);
  return `ol_${slug || createHash("sha256").update(name).digest("hex").slice(0, 12)}`;
}

// The vendor's error, read from an answer that is not ok.
export async function body(res: Response): Promise<any> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
