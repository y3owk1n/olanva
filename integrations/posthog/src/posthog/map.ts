import type { RoutedEvent } from "@fluxwren/plugin-kit";

// Pure, so the browser part shares it. Field names from posthog.com/docs/api/capture (read 2026-12-21).
export type PostHogSettings = { host: string; apiKey: string; groupType: string; projectId?: string | undefined; personalApiKey?: string | undefined };

export type PostHogEvent = { event: string; distinct_id: string; properties: Record<string, unknown>; timestamp?: string; uuid?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function mapPostHog(e: RoutedEvent, s: PostHogSettings): PostHogEvent | null {
  const ev = e as Record<string, any>;
  const props = (ev["properties"] ?? {}) as Record<string, unknown>;
  const ctx = (ev["context"] ?? {}) as Record<string, any>;
  const page = (ctx["page"] ?? {}) as Record<string, unknown>;
  const common: Record<string, unknown> = { $lib: "fluxwren", ...(ctx["ip"] ? { $ip: ctx["ip"] } : {}) };
  const userId = ev["userId"] as string | undefined;
  const anonymousId = ev["anonymousId"] as string | undefined;
  const timestamp = (ev["timestamp"] ?? ev["receivedAt"]) as string | undefined;
  const base = (distinctId: string | undefined) => {
    if (!distinctId) return null;
    return { distinct_id: String(distinctId), ...(UUID.test(e.messageId) ? { uuid: e.messageId } : {}), ...(timestamp ? { timestamp } : {}) };
  };
  const out = (event: string, distinctId: string | undefined, properties: Record<string, unknown>): PostHogEvent | null => {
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
      // $anon_distinct_id is how posthog-js links the visitor. Not in the docs read, so not verified.
      return out("$identify", who, { $set: ev["traits"] ?? {}, ...(userId && anonymousId ? { $anon_distinct_id: anonymousId } : {}) });
    case "group":
      return out("$groupidentify", who, { $group_type: s.groupType, $group_key: String(ev["groupId"]), $group_set: ev["traits"] ?? {} });
    case "alias":
      return out("$create_alias", ev["previousId"] as string | undefined, { alias: userId });
    default:
      return null;
  }
}
