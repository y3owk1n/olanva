import { loadScript, type BrowserPart } from "@olanva/plugin-kit/browser";
import { mapTikTok, tiktokProperties, type TikTokSettings } from "./map.js";

type Ttq = unknown[] & Record<string, any>;
const w = globalThis as unknown as { ttq?: Ttq; TiktokAnalyticsObject?: string };
const SCRIPT = "https://analytics.tiktok.com/i18n/pixel/events.js";
const METHODS = [
  "page",
  "track",
  "identify",
  "instances",
  "debug",
  "on",
  "off",
  "once",
  "ready",
  "alias",
  "group",
  "enableCookie",
  "disableCookie",
  "holdConsent",
  "revokeConsent",
  "grantConsent",
];

// The queue TikTok's base code makes, so calls before the script loads wait in it.
function ttq(): Ttq {
  if (w.ttq) return w.ttq;
  const q = [] as unknown as Ttq;
  const defer = (t: Ttq, m: string) => (t[m] = (...a: unknown[]) => void t.push([m, ...a]));
  for (const m of METHODS) defer(q, m);
  q["methods"] = METHODS;
  q["setAndDefer"] = defer;
  q["instance"] = (id: string) => {
    const e = (q["_i"][id] ?? []) as Ttq;
    for (const m of METHODS) defer(e, m);
    return e;
  };
  w.TiktokAnalyticsObject = "ttq";
  w.ttq = q;
  return q;
}

// The TikTok pixel, sending only what Olanva routes to it, each event with the id the
// Events API also sends (B40). Page views on address changes are off.
export const part: BrowserPart<TikTokSettings> = {
  async load(s) {
    const q = ttq();
    q["_i"] = q["_i"] ?? {};
    q["_i"][s.pixelCode] = [];
    q["_i"][s.pixelCode]._u = SCRIPT;
    q["_t"] = { ...q["_t"], [s.pixelCode]: Date.now() };
    q["_o"] = {
      ...q["_o"],
      [s.pixelCode]: {
        historyObserver: false,
        ...((navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl && { limited_data_use: true }),
      },
    };
    await loadScript(`${SCRIPT}?sdkid=${encodeURIComponent(s.pixelCode)}&lib=ttq`);
  },
  consent(allowed) {
    const q = ttq();
    if (allowed) q["grantConsent"]();
    else q["revokeConsent"]();
  },
  async send(event, s) {
    const pixel = ttq()["instance"](s.pixelCode);
    if (event.type === "page") return void pixel["page"]();
    const p = mapTikTok(event, s);
    if (!p) return;
    pixel["track"](p.event, tiktokProperties((event["properties"] ?? {}) as Record<string, unknown>), {
      event_id: p.event_id,
    });
  },
};
