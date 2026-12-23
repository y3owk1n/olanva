import { visitOf } from "@olanva/plugin-kit/standard";
import type { RoutedEvent } from "@olanva/plugin-kit";

// Pure, so the browser part shares it. Field names from posthog.com/docs/api/capture (read 2026-12-21).
export type PostHogSettings = {
  host: string;
  apiKey: string;
  groupType: string;
  projectId?: string | undefined;
  personalApiKey?: string | undefined;
};

export type PostHogEvent = {
  event: string;
  distinct_id: string;
  properties: Record<string, unknown>;
  timestamp?: string;
  uuid?: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function mapPostHog(e: RoutedEvent, s: PostHogSettings): PostHogEvent | null {
  const ev = e as Record<string, any>;
  const props = (ev["properties"] ?? {}) as Record<string, unknown>;
  const ctx = (ev["context"] ?? {}) as Record<string, any>;
  const page = (ctx["page"] ?? {}) as Record<string, unknown>;
  const userId = ev["userId"] as string | undefined;
  const visit = visitOf(ev);
  const common: Record<string, unknown> = {
    $lib: "olanva",
    ...(ctx["ip"] ? { $ip: ctx["ip"] } : {}),
    ...(ctx["userAgent"] ? { $raw_user_agent: ctx["userAgent"] } : {}),
    // What its web analytics and channels are worked out from.
    ...visit.utm,
    ...Object.fromEntries(
      Object.entries((ctx["clickIds"] ?? {}) as Record<string, unknown>).filter(([k]) =>
        /^(gclid|gbraid|wbraid|fbclid|msclkid|ttclid|li_fat_id)$/.test(k),
      ),
    ),
    ...(visit.host && { $host: visit.host }),
    ...(visit.referrer && { $referrer: visit.referrer, $referring_domain: visit.referringDomain }),
    ...(visit.session && { $session_id: visit.session.id }),
    // PostHog charges up to four times as much for an event with a person. A visitor nobody knows needs none, and
    // gets one, with what they did before, once they are known.
    ...((e.type === "track" || e.type === "page" || e.type === "screen") &&
      !userId && { $process_person_profile: false }),
  };
  const anonymousId = ev["anonymousId"] as string | undefined;
  const timestamp = (ev["timestamp"] ?? ev["receivedAt"]) as string | undefined;
  const base = (distinctId: string | undefined) => {
    if (!distinctId) return null;
    return {
      distinct_id: String(distinctId),
      ...(UUID.test(e.messageId) ? { uuid: e.messageId } : {}),
      ...(timestamp ? { timestamp } : {}),
    };
  };
  const out = (
    event: string,
    distinctId: string | undefined,
    properties: Record<string, unknown>,
  ): PostHogEvent | null => {
    const b = base(distinctId);
    return b ? { event, ...b, properties: { ...common, ...properties } } : null;
  };
  const who = userId ?? anonymousId;
  switch (e.type) {
    case "track":
      return out(String(e.event), who, props);
    case "page":
      return out("$pageview", who, {
        ...props,
        $current_url: props["url"] ?? page["url"],
        $pathname: props["path"] ?? page["path"],
        $referrer: props["referrer"] ?? page["referrer"],
        $title: props["title"] ?? page["title"],
      });
    case "screen":
      return out("$screen", who, { ...props, $screen_name: ev["name"] });
    case "identify":
      // $anon_distinct_id is how posthog-js links the visitor, and what PostHog's ingestion reads.
      return out("$identify", who, {
        $set: ev["traits"] ?? {},
        ...(userId && anonymousId ? { $anon_distinct_id: anonymousId } : {}),
      });
    case "group":
      return out("$groupidentify", who, {
        $group_type: s.groupType,
        $group_key: String(ev["groupId"]),
        $group_set: ev["traits"] ?? {},
      });
    case "alias":
      // PostHog adds the alias to the person of the distinct id, and refuses one who is already known.
      return out("$create_alias", userId, { alias: ev["previousId"] });
    default:
      return null;
  }
}
