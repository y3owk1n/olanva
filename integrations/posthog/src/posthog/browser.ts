import type { BrowserPart } from "@fluxwren/plugin-kit/browser";
import { mapPostHog, type PostHogSettings } from "./map.js";

// One event from the page to the capture endpoint, with no PostHog library.
export const part: BrowserPart<PostHogSettings> = {
  async send(event, s) {
    const p = mapPostHog(event, s);
    if (!p) return;
    const res = await fetch(`${s.host.replace(/\/$/, "")}/i/v0/e/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_key: s.apiKey, ...p }),
      keepalive: true,
    });
    if (!res.ok) throw new Error(`PostHog answered ${res.status}`);
  },
};
