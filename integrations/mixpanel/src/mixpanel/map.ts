import { uuidv5 } from "@fluxwren/plugin-kit/ids";
import type { RoutedEvent } from "@fluxwren/plugin-kit";

// Pure, so the browser part shares it. From docs.mixpanel.com/reference/import-events and
// the Simplified ID Merge page (read 2026-12-21).
export type MixpanelSettings = { host: string; token: string; pageEventName: string; gdprToken?: string | undefined };

export type MixpanelEvent = { event: string; properties: Record<string, unknown> & { time: number; distinct_id: string; $insert_id: string } };
export type MixpanelProfile = { $engage: { $distinct_id: string; $set: Record<string, unknown> } };
export type MixpanelPayload = MixpanelEvent | MixpanelProfile;

// $insert_id must be at most 36 bytes of letters, digits and -.
const INSERT_ID = /^[A-Za-z0-9-]{1,36}$/;
const INSERT_NS = "6f1c2a52-3c1e-5b8e-9a4d-0f6b1d2e3c4a";

export function insertId(messageId: string): string {
  return INSERT_ID.test(messageId) ? messageId : uuidv5(messageId, INSERT_NS);
}

export function mapMixpanel(e: RoutedEvent, s: MixpanelSettings): MixpanelPayload | null {
  const ev = e as Record<string, any>;
  const userId = ev["userId"] as string | undefined;
  const anonymousId = ev["anonymousId"] as string | undefined;
  if (e.type === "identify") {
    // Profiles go to /engage. The link to the visitor comes from the next event carrying both ids.
    if (!userId) return null;
    return { $engage: { $distinct_id: userId, $set: ev["traits"] ?? {} } };
  }
  if (e.type !== "track" && e.type !== "page" && e.type !== "screen") return null;
  const at = Date.parse((ev["timestamp"] ?? ev["receivedAt"]) as string);
  if (Number.isNaN(at)) return null;
  const ctx = (ev["context"] ?? {}) as Record<string, any>;
  const page = (ctx["page"] ?? {}) as Record<string, unknown>;
  const props = (ev["properties"] ?? {}) as Record<string, unknown>;
  const name = e.type === "track" ? String(e.event) : e.type === "page" ? s.pageEventName : "Screen Viewed";
  return {
    event: name,
    properties: {
      ...props,
      ...(e.type === "page" ? { current_url: props["url"] ?? page["url"], current_page_title: props["title"] ?? page["title"] } : {}),
      time: at,
      // The JS library's form for a visitor not yet identified. Not verified for /import.
      distinct_id: userId ?? `$device:${anonymousId}`,
      $insert_id: insertId(e.messageId),
      ...(anonymousId ? { $device_id: anonymousId } : {}),
      ...(userId ? { $user_id: userId } : {}),
      ...(ctx["ip"] ? { ip: ctx["ip"] } : {}),
      mp_lib: "fluxwren",
    },
  };
}
