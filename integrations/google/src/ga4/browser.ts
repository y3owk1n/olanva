import type { BrowserPart } from "@olanva/plugin-kit/browser";
import { gtag, loadGtag } from "../google/gtag.js";
import { ga4Event, type Ga4Settings } from "./map.js";

// GA4 through the Google tag, with its automatic page view off, so it sends only what Olanva
// routes to it.
// What the visitor allows, as the server says it too (B56). GA4 passes sales on to a linked Google Ads.
const consents = (allowed: boolean, purposes: readonly string[]) => {
  const ads = allowed && purposes.includes("marketing") ? "granted" : "denied";
  return {
    analytics_storage: allowed ? "granted" : "denied",
    ad_storage: ads,
    ad_user_data: ads,
    ad_personalization: ads,
  } as const;
};

export const part: BrowserPart<Ga4Settings> = {
  async load(s, purposes) {
    // Only what is granted, as the rest starts denied and Google Ads may have its own on this page.
    const granted = Object.fromEntries(
      Object.entries(consents(true, purposes)).filter(([, v]) => v === "granted"),
    ) as Record<string, "granted">;
    await loadGtag(s.measurementId, { send_page_view: false }, granted);
  },
  consent(allowed, _s, purposes) {
    gtag("consent", "update", consents(allowed, purposes));
  },
  async send(event, s) {
    const e = ga4Event(event);
    if (e)
      gtag("event", e.name, {
        ...e.params,
        ...(typeof event["userId"] === "string" && { user_id: event["userId"] }),
        send_to: s.measurementId,
      });
  },
};
