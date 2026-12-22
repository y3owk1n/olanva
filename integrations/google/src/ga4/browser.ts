import type { BrowserPart } from "@fluxwren/plugin-kit/browser";
import { gtag, loadGtag } from "../google/gtag.js";
import { ga4Event, type Ga4Settings } from "./map.js";

// GA4 through the Google tag, with its automatic page view off, so it sends only what Fluxwren
// routes to it.
export const part: BrowserPart<Ga4Settings> = {
  async load(s) {
    await loadGtag(s.measurementId, { send_page_view: false }, { analytics_storage: "granted" });
  },
  consent(allowed) {
    gtag("consent", "update", { analytics_storage: allowed ? "granted" : "denied" });
  },
  async send(event, s) {
    const e = ga4Event(event);
    if (e) gtag("event", e.name, { ...e.params, send_to: s.measurementId });
  },
};
