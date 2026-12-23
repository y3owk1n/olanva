import { uuidv5 } from "@olanva/plugin-kit/ids";
import { visitOf } from "@olanva/plugin-kit/standard";
import type { RoutedEvent } from "@olanva/plugin-kit";

// Pure, so the browser part shares it. From docs.mixpanel.com/reference/import-events and
// the Simplified ID Merge page (read 2026-12-21).
export type MixpanelSettings = { host: string; token: string; pageEventName: string; gdprToken?: string | undefined };

export type MixpanelEvent = {
  event: string;
  properties: Record<string, unknown> & { time: number; distinct_id: string; $insert_id: string };
};
export type MixpanelProfile = { $engage: { $distinct_id: string; $set: Record<string, unknown> } };
export type MixpanelPayload = MixpanelEvent | MixpanelProfile;

// $insert_id must be at most 36 bytes of letters, digits and -.
const INSERT_ID = /^[A-Za-z0-9-]{1,36}$/;
const INSERT_NS = "6f1c2a52-3c1e-5b8e-9a4d-0f6b1d2e3c4a";

export function insertId(messageId: string): string {
  return INSERT_ID.test(messageId) ? messageId : uuidv5(messageId, INSERT_NS);
}

// A person's details by the names Mixpanel shows, searches and passes on to other tools.
const DETAILS: Record<string, string> = {
  email: "$email",
  name: "$name",
  firstname: "$first_name",
  first_name: "$first_name",
  lastname: "$last_name",
  last_name: "$last_name",
  phone: "$phone",
  avatar: "$avatar",
  createdat: "$created",
  created_at: "$created",
};
const details = (traits: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(traits).map(([k, v]) => [
      Object.hasOwn(DETAILS, k.toLowerCase()) ? DETAILS[k.toLowerCase()]! : k,
      v,
    ]),
  );

// Mixpanel reads the browser off its own library alone, so it is read here. The first that fits, as Edge says
// it is Chrome and Chrome that it is Safari.
const BROWSERS: [name: string, is: RegExp][] = [
  ["Microsoft Edge", /Edg/],
  ["Opera", /OPR\//],
  ["Samsung Internet", /SamsungBrowser/],
  ["Chrome iOS", /CriOS/],
  ["Firefox", /Firefox|FxiOS/],
  ["Chrome", /Chrome/],
  ["Mobile Safari", /Mobile.*Safari/],
  ["Safari", /Safari/],
];
const SYSTEMS: [name: string, is: RegExp][] = [
  ["iOS", /iPhone|iPad|iPod/],
  ["Android", /Android/],
  ["Windows", /Windows/],
  ["Chrome OS", /CrOS/],
  ["Mac OS X", /Mac OS X|Macintosh/],
  ["Linux", /Linux/],
];
const firstOf = (list: [string, RegExp][], ua: unknown) =>
  typeof ua === "string" ? list.find(([, is]) => is.test(ua))?.[0] : undefined;

export function mapMixpanel(e: RoutedEvent, s: MixpanelSettings): MixpanelPayload | null {
  const ev = e as Record<string, any>;
  const userId = ev["userId"] as string | undefined;
  const anonymousId = ev["anonymousId"] as string | undefined;
  if (e.type === "identify") {
    // Profiles go to /engage. The link to the visitor comes from the next event carrying both ids.
    if (!userId) return null;
    return { $engage: { $distinct_id: userId, $set: details((ev["traits"] ?? {}) as Record<string, unknown>) } };
  }
  if (e.type !== "track" && e.type !== "page" && e.type !== "screen") return null;
  const at = Date.parse((ev["timestamp"] ?? ev["receivedAt"]) as string);
  if (Number.isNaN(at)) return null;
  const ctx = (ev["context"] ?? {}) as Record<string, any>;
  const page = (ctx["page"] ?? {}) as Record<string, unknown>;
  const props = (ev["properties"] ?? {}) as Record<string, unknown>;
  const name = e.type === "track" ? String(e.event) : e.type === "page" ? s.pageEventName : "Screen Viewed";
  const visit = visitOf(ev);
  const [browser, os] = [firstOf(BROWSERS, ctx["userAgent"]), firstOf(SYSTEMS, ctx["userAgent"])];
  return {
    event: name,
    properties: {
      ...visit.utm,
      ...(visit.referrer && { $referrer: visit.referrer }),
      ...(visit.referringDomain && { $referring_domain: visit.referringDomain }),
      ...(browser && { $browser: browser }),
      ...(os && { $os: os }),
      ...props,
      ...(e.type === "page"
        ? { $current_url: props["url"] ?? page["url"], current_page_title: props["title"] ?? page["title"] }
        : {}),
      time: at,
      // The JS library's form for a visitor not yet identified. Not verified for /import.
      distinct_id: userId ?? `$device:${anonymousId}`,
      $insert_id: insertId(e.messageId),
      ...(anonymousId ? { $device_id: anonymousId } : {}),
      ...(userId ? { $user_id: userId } : {}),
      ...(ctx["ip"] ? { ip: ctx["ip"] } : {}),
      mp_lib: "olanva",
    },
  };
}
