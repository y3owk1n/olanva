import type { z } from "zod";
import { defineDestination, type Audience, type DestinationModule, type SendContext } from "../module.js";

type Def<S> = {
  name: string;
  title: string;
  settings: z.ZodType<S>;
  secrets: readonly string[];
  guide?: readonly string[];
  audience: Audience<S>;
  check(settings: S, ctx: SendContext): Promise<{ ok: boolean; message: string; field?: string }>;
};

// An ad audience destination (D25): no rules and no events, only audiences synced to it. Ads, so
// protected under approvals and needing marketing by default (D23).
export function defineAudience<S>(d: Def<S>): DestinationModule<S> {
  return defineDestination<S>({
    ...d,
    category: "ads",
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

// The vendor's error, read from an answer that is not ok.
export async function body(res: Response): Promise<any> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
