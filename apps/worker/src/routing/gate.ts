import { noBrowserConsent, profileOf, profilePurposes } from "@olanva/people";
import { check, identifiersOf, identityRules, type Config } from "@olanva/config";
import { idHash, sources, suppressed, type Tx } from "@olanva/db";
import type { RawLogLine } from "@olanva/spec";
import { inArray } from "drizzle-orm";
import { openLines } from "../rawlog.js";

export type Gated =
  | { line: RawLogLine; verdict: "erased" | "blocked" }
  | { line: RawLogLine; verdict: "pass"; body: Record<string, any>; profile: string | null; granted: Set<string> };

// Raw log lines read again, as the router would judge them now (B36, B103): nothing of an erased
// or suppressed person, nothing the plan blocks, and the purposes each event carries.
export async function gate(tx: Tx, ws: string, config: Config, lines: RawLogLine[]): Promise<Gated[]> {
  const opened = await openLines(tx, ws, lines);
  const rules = identityRules(config);
  // Where a phone number with no country is from, as when it came (B45). A removed source's too.
  const from = lines.length
    ? await tx
        .select({ id: sources.id, country: sources.country })
        .from(sources)
        .where(inArray(sources.id, [...new Set(lines.map((l) => l.src))]))
    : [];
  const countries = new Map(from.map((s) => [s.id, s.country ?? undefined]));
  const ids = new Map(
    opened.map((o) => [
      o.line.id,
      identifiersOf(o.event, rules, countries.get(o.line.src)).map((i) => idHash(i.type, i.value)),
    ]),
  );
  const gone = await suppressed(tx, ws, [...ids.values()].flat());
  const out: Gated[] = [];
  for (const { line, event, erased } of opened) {
    const hashes = ids.get(line.id)!;
    // A line written while its person was being erased has a fresh key, so suppression counts too.
    if (erased || hashes.some((h) => gone.has(h))) {
      out.push({ line, verdict: "erased" });
      continue;
    }
    const body = { ...event, messageId: line.id } as Record<string, any>;
    if (check(config.plan, body as { type: string }).action === "block") {
      out.push({ line, verdict: "blocked" });
      continue;
    }
    // B58: an event no browser collected goes by its profile's choices.
    const profile = await profileOf(tx, ws, config, body, countries.get(line.src));
    const purposes = noBrowserConsent(body)
      ? await profilePurposes(tx, ws, profile)
      : (body["context"].consent.purposes as string[]);
    out.push({ line, verdict: "pass", body, profile, granted: new Set(["necessary", ...purposes]) });
  }
  return out;
}
