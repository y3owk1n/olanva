import { commerce, contact, offlineOf } from "@olanva/plugin-kit/standard";
import type { RoutedEvent } from "@olanva/plugin-kit";

// Field names from the Data Manager API ingest reference (prd/research.md, read 2026-12-21).
export type GoogleAdsSettings = {
  conversionId: string;
  conversionLabel: string;
  customerId: string;
  loginCustomerId?: string | undefined;
  conversionActionId: string;
  // For what happened off the site, as Google takes those only under an action of another type.
  offlineActionId?: string | undefined;
  serviceAccountKey: string;
};

export type DmEvent = {
  eventTimestamp: string;
  transactionId: string;
  eventSource: "WEB" | "IN_STORE" | "PHONE" | "OTHER";
  conversionValue?: number;
  currency?: string;
  adIdentifiers?: { gclid?: string; gbraid?: string; wbraid?: string };
  // Where they bought, which Google can match by too. Not for one off the site.
  eventDeviceInfo?: { ipAddress?: string; userAgent?: string };
  userData?: { userIdentifiers: Record<string, string>[] };
  consent?: { adUserData: string; adPersonalization: string };
  // A sale made off the site or a CRM's. Not part of what Google gets.
  offline?: true;
};

// The tag and the API send the same id, which is how Google counts the conversion once: the
// order id when there is one, else the event id.
export const transactionOf = (e: RoutedEvent) =>
  commerce((e["properties"] ?? {}) as Record<string, unknown>).orderId ?? e.messageId;

// A sale made off the site, or one a CRM says was closed.
export const isOffline = (e: RoutedEvent) =>
  !!offlineOf(e) || (e["context"] as { connector?: { crm?: boolean } } | undefined)?.connector?.crm === true;

const CLICKS = ["gclid", "gbraid", "wbraid"] as const;

// Every track event routed here is a conversion of the configured action.
export function mapGoogleAds(e: RoutedEvent, _s: GoogleAdsSettings): DmEvent | null {
  if (e.type !== "track") return null;
  const ev = e as Record<string, any>;
  const c = commerce((ev["properties"] ?? {}) as Record<string, unknown>);
  const at = Date.parse(String(ev["timestamp"] ?? ev["receivedAt"] ?? ""));
  const clicks: Record<string, string> = {};
  for (const k of CLICKS) {
    const v = ev["context"]?.["clickIds"]?.[k];
    if (typeof v === "string" && v) clicks[k] = v;
  }
  const who = contact(ev);
  const where = offlineOf(ev);
  const offline = isOffline(e);
  const { ip, userAgent } = (ev["context"] ?? {}) as { ip?: string; userAgent?: string };
  // Each identifier holds one value. Hashed in place by the platform (hashed paths below).
  const ids: Record<string, string>[] = [];
  if (who.email) ids.push({ emailAddress: who.email });
  if (who.phone) ids.push({ phoneNumber: who.phone });
  const purposes = ev["context"]?.["consent"]?.["purposes"] as string[] | undefined;
  const ads = purposes ? (purposes.includes("marketing") ? "CONSENT_GRANTED" : "CONSENT_DENIED") : undefined;
  return {
    eventTimestamp: new Date(Number.isNaN(at) ? Date.now() : at).toISOString(),
    transactionId: transactionOf(e),
    eventSource: where
      ? { store: "IN_STORE" as const, phone: "PHONE" as const, other: "OTHER" as const }[where]
      : offline
        ? "OTHER"
        : "WEB",
    ...(c.value !== undefined && { conversionValue: c.value }),
    ...(c.currency && { currency: c.currency }),
    ...(Object.keys(clicks).length && { adIdentifiers: clicks }),
    ...(!offline &&
      (ip || userAgent) && { eventDeviceInfo: { ...(ip && { ipAddress: ip }), ...(userAgent && { userAgent }) } }),
    ...(ids.length && { userData: { userIdentifiers: ids } }),
    // B56: the event's consent in Data Manager's form.
    ...(ads && { consent: { adUserData: ads, adPersonalization: ads } }),
    ...(offline && { offline: true as const }),
  };
}
