import { createHash } from "node:crypto";
import { z } from "zod";
import { defineDestination, type Audience, type DestinationModule, type ErasedId, type Erasure, type SendContext } from "../module.js";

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
};

// An audience destination: no rules and no events, only audiences synced to it (D25, D29). It
// needs marketing by default. An ad one is protected under approvals (D23).
export function defineAudience<S>(d: Def<S>): DestinationModule<S> {
  return defineDestination<S>({
    ...d,
    category: d.category ?? "ads",
    defaultPath: "server",
    purposes: ["marketing"],
    map: () => null,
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
export function allowed(traits: Record<string, unknown> | undefined, reserved: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(traits ?? {}).filter(([k]) => !reserved.includes(k.toLowerCase())));
}

// The true or false attribute an audience sets where a tool has no lists: its name, readable in
// the tool's own segment filter, and short.
export function flag(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);
  return `fw_${slug || createHash("sha256").update(name).digest("hex").slice(0, 12)}`;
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
