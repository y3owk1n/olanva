import { loadScript, type BrowserPart } from "@fluxwren/plugin-kit/browser";
import { mapMeta, META_STANDARD, type MetaSettings } from "./map.js";

type Fbq = ((...args: unknown[]) => void) & { callMethod?: (...a: unknown[]) => void; queue: unknown[][]; push: unknown; loaded: boolean; version: string };
const w = globalThis as unknown as { fbq?: Fbq; _fbq?: Fbq };

// The pixel's own queue, as Meta's base code makes it, so calls before the script loads wait.
function fbq(...args: unknown[]): void {
  if (!w.fbq) {
    const q = function (...a: unknown[]) {
      if (q.callMethod) q.callMethod(...a);
      else q.queue.push(a);
    } as Fbq;
    q.push = q;
    q.loaded = true;
    q.version = "2.0";
    q.queue = [];
    w.fbq = q;
    w._fbq ??= q;
  }
  w.fbq(...args);
}

// The Meta pixel. Its automatic events are off, so it sends only what Fluxwren routes to it,
// each with the event id the Conversions API also sends (B40).
export const part: BrowserPart<MetaSettings> = {
  async load(s) {
    fbq("set", "autoConfig", false, s.pixelId);
    fbq("consent", "grant");
    fbq("init", s.pixelId);
    await loadScript("https://connect.facebook.net/en_US/fbevents.js");
  },
  consent(allowed) {
    fbq("consent", allowed ? "grant" : "revoke");
  },
  async send(event, s) {
    const p = mapMeta(event, s);
    if (!p) return;
    fbq(META_STANDARD.has(p.event_name) ? "trackSingle" : "trackSingleCustom", s.pixelId, p.event_name, p.custom_data ?? {}, { eventID: p.event_id });
  },
};
