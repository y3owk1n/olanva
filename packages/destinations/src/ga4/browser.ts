import { loadScript, type BrowserPart } from "../browser-part.js";
import { ga4Event, type Ga4Settings } from "./map.js";

// GA4's own data layer, under a name of its own, so the consent reader never mistakes Fluxwren's
// calls for the site's consent mode state.
const LAYER = "fwDataLayer";
const w = globalThis as unknown as Record<string, unknown[] | undefined>;

function gtag(..._args: unknown[]): void {
  // gtag reads Arguments objects, not arrays.
  (w[LAYER] ??= []).push(arguments);
}

// GA4 through the Google tag, with its automatic page view off, so it sends only what Fluxwren
// routes to it.
export const part: BrowserPart<Ga4Settings> = {
  async load(s) {
    gtag("consent", "default", { analytics_storage: "granted", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" });
    gtag("js", new Date());
    gtag("config", s.measurementId, { send_page_view: false });
    await loadScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(s.measurementId)}&l=${LAYER}`);
  },
  consent(allowed) {
    gtag("consent", "update", { analytics_storage: allowed ? "granted" : "denied" });
  },
  async send(event, s) {
    const e = ga4Event(event);
    if (e) gtag("event", e.name, { ...e.params, send_to: s.measurementId });
  },
};
