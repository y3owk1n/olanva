import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Reader, type Response } from "mmdb-lib";
import { PRIVATE_RANGES, within } from "@olanva/cookies";

// B317: the country an address is in, as two letters. What the site's own platform or CDN says comes
// first, as it knows best. Else a public domain list that ships with this, so nobody's address is asked
// about anywhere else. Nothing nearer than a country is kept.
const SAID = ["cf-ipcountry", "x-vercel-ip-country", "cloudfront-viewer-country", "x-country-code"];
let list: Reader<Response> | undefined;

export function countryOf(header: (name: string) => string | undefined, ip: string | undefined): string | undefined {
  // XX and T1 are Cloudflare's for not known, and Tor.
  for (const h of SAID) {
    const said = header(h)?.toUpperCase();
    if (said && /^[A-Z]{2}$/.test(said) && said !== "XX" && said !== "ZZ") return said;
  }
  // The list names a country for a home network's own addresses too, which are nowhere.
  if (!ip || within(ip, PRIVATE_RANGES)) return undefined;
  list ??= new Reader(
    readFileSync(
      join(
        dirname(createRequire(import.meta.url).resolve("@ip-location-db/geo-whois-asn-country-mmdb/package.json")),
        "geo-whois-asn-country.mmdb",
      ),
    ),
  );
  try {
    // A flatter row than the ones it knows of.
    return (list.get(ip) as { country_code?: string } | null)?.country_code || undefined;
  } catch {
    return undefined;
  }
}
