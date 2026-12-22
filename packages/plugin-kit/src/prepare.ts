import { createHash } from "node:crypto";
import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/min";
import type { DestinationModule, Issue, RoutedEvent } from "./destination.js";
import { eventCountry, normalise, rewrite, type E164 } from "./pii.js";

export type Prepared = { skip: string } | { payload: unknown; issues: Issue[] };

export const e164: E164 = (v, country) => {
  const n = parsePhoneNumberFromString(v, country ? { defaultCountry: country as CountryCode } : undefined);
  return n?.isPossible() ? n.number : undefined;
};

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

// What the platform sends for an event: the module's filter and map, then personal fields
// normalised and hashed (D14), then validate. The worker, preview and test sends all use it.
// country: the source's default, for phone numbers the event gives no country for (B45).
// override: the destination's mapping overrides (D21), before hashing so their fields are hashed too.
export async function prepare(
  module: DestinationModule<any>,
  event: RoutedEvent,
  settings: unknown,
  opts: { country?: string | undefined; override?: (payload: unknown) => void } = {},
): Promise<Prepared> {
  if (module.filter && !module.filter(event, settings)) return { skip: "filter" };
  const why = module.skip?.(event, settings);
  if (why) return { skip: why };
  const payload = module.map(event, settings);
  if (payload === null || payload === undefined) return { skip: "nothing to send for this event" };
  opts.override?.(payload);
  const country = eventCountry(event) ?? opts.country;
  await rewrite(payload, module.hashed ?? [], (v, kind) => {
    const n = normalise(kind, v, country, e164);
    return n === undefined ? undefined : sha256(n);
  });
  return { payload, issues: module.validate(payload) };
}
