import type { BrowserPart } from "@fluxwren/plugin-kit/browser";
import { mapMixpanel, type MixpanelSettings } from "./map.js";

// /track and /engage with the token in the body, as a form post so the browser needs no preflight.
export const part: BrowserPart<MixpanelSettings> = {
  async send(event, s) {
    const p = mapMixpanel(event, s);
    if (!p) return;
    const base = s.host.replace(/\/$/, "");
    const [path, data] =
      "$engage" in p
        ? ["/engage", [{ $token: s.token, $distinct_id: p.$engage.$distinct_id, $set: p.$engage.$set }]]
        : ["/track", [{ event: p.event, properties: { ...p.properties, token: s.token } }]];
    const res = await fetch(`${base}${path}?verbose=1`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `data=${encodeURIComponent(JSON.stringify(data))}`,
      keepalive: true,
    });
    const v = (await res.json().catch(() => ({}))) as { status?: number; error?: string };
    if (!res.ok || v.status === 0) throw new Error(v.error ?? `Mixpanel answered ${res.status}`);
  },
};
