import { hashOnPage, type BrowserPart } from "@olanva/plugin-kit/browser";
import { gtag, loadGtag } from "../google/gtag.js";
import { commerce, contact } from "@olanva/plugin-kit/standard";
import { transactionOf, type GoogleAdsSettings } from "./map.js";

const GRANTED = { ad_storage: "granted", ad_user_data: "granted", ad_personalization: "granted" } as const;

// A Google Ads conversion through the Google tag, with enhanced conversions hashed on the page
// (B46), under the transaction id the Data Manager copy also sends.
export const part: BrowserPart<GoogleAdsSettings> = {
  async load(s) {
    await loadGtag(s.conversionId, { send_page_view: false }, GRANTED);
  },
  consent(allowed) {
    gtag(
      "consent",
      "update",
      allowed ? GRANTED : { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" },
    );
  },
  async send(event, s) {
    if (event.type !== "track") return;
    const who = contact(event);
    if (who.email || who.phone) {
      const user: Record<string, unknown> = {
        ...(who.email && { sha256_email_address: who.email }),
        ...(who.phone && { sha256_phone_number: who.phone }),
      };
      await hashOnPage(
        user,
        [
          { path: "sha256_email_address", kind: "email_google" },
          { path: "sha256_phone_number", kind: "phone" },
        ],
        event,
      );
      if (Object.keys(user).length) gtag("set", "user_data", user);
    }
    const c = commerce((event["properties"] ?? {}) as Record<string, unknown>);
    gtag("event", "conversion", {
      send_to: `${s.conversionId}/${s.conversionLabel}`,
      transaction_id: transactionOf(event),
      ...(c.value !== undefined && { value: c.value }),
      ...(c.currency && { currency: c.currency }),
    });
  },
};
