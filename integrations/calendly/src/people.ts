import { z } from "zod";
import { defineSource, eventSetting, hmac, same, text } from "@olanva/plugin-kit";

// Who made a booking, which Calendly's embed doesn't say on the page. By its webhooks guide and API reference
// (developer.calendly.com/docs/webhooks/overview.md, read 2026-12-23). Not verified against a live account.
const API = "https://api.calendly.com";
const TOLERANCE_S = 300;
const settings = z.object({ event: eventSetting("Lead Created") });

// Calendly signs with a key we choose, so it is made from the token and nobody has to copy it.
const keyOf = (token: string) => hmac(token, "olanva webhook", "hex");
type Invitee = {
  uri?: unknown;
  email?: unknown;
  name?: unknown;
  first_name?: unknown;
  last_name?: unknown;
  text_reminder_number?: unknown;
  created_at?: unknown;
  old_invitee?: unknown;
  tracking?: Record<string, unknown>;
  scheduled_event?: { name?: unknown };
};

export const calendlyPeople = defineSource({
  name: "calendly-people",
  title: "Calendly, who booked",
  kind: "webhook",
  about: "Adds the name and email of each person who books, on your site or not",
  settings,
  secrets: ["token"],
  guide: [
    "In Calendly, open Integrations and apps, then API and webhooks. Under Personal access tokens, make one and copy it. Calendly is told where to send bookings by itself.",
    "With Calendly connected too, a booking made on your site is the same lead, with the visit that brought it. Pick the same event for both.",
    "Olanva's address has to be on the internet, with https.",
  ],
  async subscribe({ url, secrets, fetch }) {
    const token = secrets["token"] ?? "";
    const call = async (path: string, init: RequestInit = {}) => {
      const res = await fetch(`${API}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, any>;
      // The address is there from before, under this same token's key.
      if (res.status === 409) return body;
      if (res.status === 401) throw new Error("Calendly doesn't accept this token. Make a new one and paste it here");
      if (!res.ok) throw new Error(`Calendly answered: ${text(body["message"]) ?? `HTTP ${res.status}`}`);
      return body;
    };
    const { resource: me } = await call("/users/me");
    await call("/webhook_subscriptions", {
      method: "POST",
      body: JSON.stringify({
        url,
        events: ["invitee.created"],
        organization: me?.current_organization,
        user: me?.uri,
        scope: "user",
        signing_key: keyOf(token),
      }),
    });
  },
  verify(h, _s, secrets, now) {
    if (!secrets["token"]) return "no access token saved";
    const sent = h.header("calendly-webhook-signature");
    if (!sent) return "unsigned";
    const parts = Object.fromEntries(sent.split(",").map((p) => p.trim().split("=", 2)));
    if (!/^\d+$/.test(parts["t"] ?? "") || !parts["v1"]) return "bad signature";
    if (!same(parts["v1"], hmac(keyOf(secrets["token"]), Buffer.concat([Buffer.from(`${parts["t"]}.`), h.raw]), "hex")))
      return "bad signature";
    return Math.abs(now.getTime() / 1000 - Number(parts["t"])) > TOLERANCE_S ? "signature too old" : undefined;
  },
  hook(h, s) {
    let body: { event?: string; payload?: Invitee };
    try {
      body = JSON.parse(h.body);
    } catch {
      return { rejected: "body is not JSON" };
    }
    const p = body.payload ?? {};
    if (body.event !== "invitee.created") return { ignored: "not a new booking" };
    if (p.old_invitee) return { ignored: "the same booking at another time" };
    const uri = text(p.uri);
    if (!uri) return { rejected: "a booking with no address of its own" };
    const [first, ...rest] = (text(p.name) ?? "").split(" ");
    const traits = Object.fromEntries(
      Object.entries({
        email: text(p.email),
        phone: text(p.text_reminder_number),
        firstName: text(p.first_name) ?? first,
        lastName: text(p.last_name) ?? rest.join(" "),
      }).filter(([, v]) => v),
    );
    const utm = (k: string) => text(p.tracking?.[`utm_${k}`]);
    const campaign = Object.fromEntries(
      Object.entries({
        source: utm("source"),
        medium: utm("medium"),
        name: utm("campaign"),
        term: utm("term"),
        content: utm("content"),
      }).filter(([, v]) => v),
    );
    const at = Date.parse(String(p.created_at ?? ""));
    return {
      events: [
        {
          type: "track",
          event: s.event,
          // The page's own event of this booking has the same key, so the two are one.
          dedupKey: uri,
          shared: true,
          ...(!Number.isNaN(at) && { timestamp: new Date(at).toISOString() }),
          properties: { form: text(p.scheduled_event?.name) ?? "Calendly" },
          context: { traits, ...(Object.keys(campaign).length && { campaign, arrived: true }) },
        },
      ],
    };
  },
});
