import { commerce, contact, offlineOf } from "@fluxwren/plugin-kit/standard";
import type { RoutedEvent } from "@fluxwren/plugin-kit";

// Field names from the Data Manager API ingest reference (prd/research.md, read 2026-12-21).
export type GoogleAdsSettings = {
  conversionId: string;
  conversionLabel: string;
  customerId: string;
  loginCustomerId?: string | undefined;
  conversionActionId: string;
  serviceAccountKey: string;
};

export type DmEvent = {
  eventTimestamp: string;
  transactionId: string;
  eventSource: "WEB" | "IN_STORE" | "PHONE" | "OTHER";
  conversionValue?: number;
  currency?: string;
  adIdentifiers?: { gclid?: string; gbraid?: string; wbraid?: string };
  userData?: { userIdentifiers: Record<string, string>[] };
  consent?: { adUserData: string; adPersonalization: string };
};

// The tag and the API send the same id, which is how Google counts the conversion once: the
// order id when there is one, else the event id.
export const transactionOf = (e: RoutedEvent) => commerce((e["properties"] ?? {}) as Record<string, unknown>).orderId ?? e.messageId;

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
  const offline = offlineOf(ev);
  // Each identifier holds one value. Hashed in place by the platform (hashed paths below).
  const ids: Record<string, string>[] = [];
  if (who.email) ids.push({ emailAddress: who.email });
  if (who.phone) ids.push({ phoneNumber: who.phone });
  const purposes = ev["context"]?.["consent"]?.["purposes"] as string[] | undefined;
  const ads = purposes ? (purposes.includes("marketing") ? "CONSENT_GRANTED" : "CONSENT_DENIED") : undefined;
  return {
    eventTimestamp: new Date(Number.isNaN(at) ? Date.now() : at).toISOString(),
    transactionId: transactionOf(e),
    eventSource: offline ? { store: "IN_STORE" as const, phone: "PHONE" as const, other: "OTHER" as const }[offline] : ev["context"]?.["connector"]?.["crm"] ? "OTHER" : "WEB",
    ...(c.value !== undefined && { conversionValue: c.value }),
    ...(c.currency && { currency: c.currency }),
    ...(Object.keys(clicks).length && { adIdentifiers: clicks }),
    ...(ids.length && { userData: { userIdentifiers: ids } }),
    // B56: the event's consent in Data Manager's form.
    ...(ads && { consent: { adUserData: ads, adPersonalization: ads } }),
  };
}
