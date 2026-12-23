import { createHash } from "node:crypto";
import type { DestinationModule } from "@olanva/destinations";
import type { Config } from "./schema.js";

// Keys sorted at every level, so equal configs are equal strings (D23 hashes).
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

// An item is one entry under a keyed section, or the whole consent or identity block.
const KEYED = ["plan", "destinations", "rules", "rollups", "audiences", "traitQueries"] as const;
export function items(c: Config): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const section of KEYED) for (const [k, v] of Object.entries(c[section] ?? {})) out.set(`${section}.${k}`, v);
  if (c.consent !== undefined) out.set("consent", c.consent);
  if (c.identity !== undefined) out.set("identity", c.identity);
  return out;
}

// A removed item hashes as null.
export function itemHash(key: string, value: unknown): string {
  return createHash("sha256")
    .update(`${key}\n${canonicalJson(value ?? null)}`)
    .digest("hex");
}

// D23: ad destinations, conversion events and the consent map, in either config.
export function isProtected(
  item: string,
  configs: Config[],
  catalogue: Record<string, DestinationModule<any>>,
): boolean {
  // Identity says which purpose sets ol_id, so it is consent too.
  if (item === "consent" || item === "identity") return true;
  const [section, ...rest] = item.split(".");
  const key = rest.join(".");
  return configs.some((c) =>
    section === "destinations"
      ? catalogue[c.destinations[key]?.module ?? ""]?.category === "ads"
      : section === "plan"
        ? c.plan[key]?.conversion === true
        : section === "rules"
          ? // A rule that emits a conversion event is as protected as the event (D23).
            c.plan[c.rules[key]?.event ?? ""]?.conversion === true
          : // An audience that syncs to an ad destination is as protected as the destination.
            section === "audiences" &&
            (c.audiences[key]?.destinations ?? []).some(
              (d) => catalogue[c.destinations[d]?.module ?? ""]?.category === "ads",
            ),
  );
}

export type Change = { item: string; change: "added" | "removed" | "changed" };

export function diff(from: Config, to: Config): Change[] {
  const a = items(from);
  const b = items(to);
  const out: Change[] = [];
  for (const [k, v] of b) {
    if (!a.has(k)) out.push({ item: k, change: "added" });
    else if (canonicalJson(a.get(k)) !== canonicalJson(v)) out.push({ item: k, change: "changed" });
  }
  for (const k of a.keys()) if (!b.has(k)) out.push({ item: k, change: "removed" });
  return out.sort((x, y) => (x.item < y.item ? -1 : 1));
}

// The published config with only the chosen draft items applied (B152).
export function applyItems(published: Config, draft: Config, chosen: readonly string[]): Config {
  const next: Config = structuredClone(published);
  const d = items(draft);
  for (const item of chosen) {
    const value = d.get(item);
    const [section, ...rest] = item.split(".");
    const key = rest.join(".");
    if ((KEYED as readonly string[]).includes(section!)) {
      const target = (next as unknown as Record<string, Record<string, unknown>>)[section!]!;
      if (value === undefined) delete target[key];
      else target[key] = structuredClone(value);
    } else if (section === "consent" || section === "identity") {
      if (value === undefined) delete next[section];
      else (next as Record<string, unknown>)[section] = structuredClone(value);
    } else throw new Error(`unknown config item ${item}`);
  }
  return next;
}
