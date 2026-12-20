import type { DestinationConfig } from "./schema.js";

type Body = Record<string, unknown>;

// The name config keys on: the event name for track, the call type otherwise.
export function eventKey(body: Body): string {
  return body["type"] === "track" ? String(body["event"]) : String(body["type"]);
}

// The rule routing an event to a destination, or undefined when it is not routed.
// A destination with no events map takes every event on its default path.
export function ruleFor(d: DestinationConfig, key: string): { path?: "server" | "browser" | "both" | undefined; as?: string | undefined } | undefined {
  return d.events ? (d.events[key] ?? d.events["*"]) : {};
}

// `as` renames a track event for this destination, on both paths.
export function renamed<T extends Body>(body: T, rule: { as?: string | undefined } | undefined): T {
  return rule?.as && body["type"] === "track" ? { ...body, event: rule.as } : body;
}
