import { z } from "zod";
import { defineSource, eventSetting, hmac, same, type SourceEvent } from "@olanva/plugin-kit";

// Messages to a business from Meta's WhatsApp Business Platform, whose field names are from
// developers.facebook.com/documentation/business-messaging/whatsapp (read 2026-12-23). Not verified
// against a live account.
const settings = z.object({
  event: eventSetting("Lead Created", "A chat counts as"),
  told: z
    .boolean()
    .default(false)
    .meta({ title: "My privacy notice says my ad tools hear of people who message me from an ad" }),
});

type Message = {
  from?: string;
  from_user_id?: string;
  id?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  referral?: { source_type?: string; source_id?: string; headline?: string; ctwa_clid?: string };
};
type Body = {
  object?: string;
  entry?: {
    changes?: {
      field?: string;
      value?: { contacts?: { profile?: { name?: string }; wa_id?: string; user_id?: string }[]; messages?: Message[] };
    }[];
  }[];
};

// The letters and digits page.code() uses, after the word the WhatsApp link puts before them.
const CODE = /\bref\s*:?\s*([2-9A-HJKMNP-Z]{5})\b/i;
const list = <T>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);

export const whatsappBusiness = defineSource({
  name: "whatsapp-business",
  title: "WhatsApp Business",
  kind: "webhook",
  about: "Adds a lead by itself when someone writes from your site or an ad",
  settings,
  secrets: ["appSecret", "verifyToken"],
  guide: [
    "This needs the WhatsApp Business Platform (the API), not only the WhatsApp Business app. In developers.facebook.com, open the app your number is on. App secret is under App settings, Basic.",
    "Make up a verify token, any long word. You type the same one in both places.",
    "Connect here first. The next page shows this source's address.",
    "Back in the app, open WhatsApp, Configuration. Paste the address and the verify token, save, and subscribe to messages. The app has to be live.",
    "What people write isn't kept. Only the code, the ad, the name and the number are, and only for chats that have a code or came from an ad.",
  ],
  greet(q, _s, secrets) {
    const token = secrets["verifyToken"];
    return token &&
      q["hub.mode"] === "subscribe" &&
      q["hub.verify_token"] !== undefined &&
      same(q["hub.verify_token"], token)
      ? q["hub.challenge"]
      : undefined;
  },
  verify(h, _s, secrets) {
    const secret = secrets["appSecret"];
    if (!secret) return "no app secret saved";
    const sent = h.header("x-hub-signature-256");
    if (!sent) return "unsigned";
    return same(sent, `sha256=${hmac(secret, h.raw, "hex")}`) ? undefined : "bad signature";
  },
  hook(h, s) {
    let body: Body;
    try {
      body = JSON.parse(h.body) as Body;
    } catch {
      return { rejected: "body is not JSON" };
    }
    if (body?.object !== "whatsapp_business_account") return { ignored: "not about a WhatsApp account" };
    const events: SourceEvent[] = [];
    for (const { field, value } of list(body.entry).flatMap((e) => list(e.changes))) {
      if (field !== "messages") continue;
      for (const m of list(value?.messages)) {
        const code = CODE.exec(m.text?.body ?? "")?.[1]?.toUpperCase();
        const ad = m.referral?.source_type === "ad" || !!m.referral?.ctwa_clid ? m.referral : undefined;
        // Someone they know, a supplier, or a chat already under way.
        if (!m.id || (!code && !m.referral)) continue;
        // A person with a username may show no number.
        const phone = m.from && /^\d{6,15}$/.test(m.from) ? `+${m.from}` : undefined;
        const user = m.from_user_id;
        if (!phone && !user) continue;
        const name = list(value?.contacts).find(
          (c) => (c.wa_id && c.wa_id === m.from) || (c.user_id && c.user_id === user),
        )?.profile?.name;
        const sent = Number(m.timestamp) * 1000;
        const timestamp = Number.isFinite(sent) && sent > 0 ? new Date(sent).toISOString() : undefined;
        const traits = { ...(phone && { phone }), ...(name && { name }) };
        const common = {
          ...(timestamp && { timestamp }),
          ...(code && { code }),
          // Only for someone who came by an ad. Whoever has a code answered on the site.
          ...(s.told && !code && timestamp && { consent: [{ purpose: "marketing", granted: true, at: timestamp }] }),
        };
        const externalIds = user ? [{ type: "whatsapp_user_id", id: user }] : [];
        events.push({ ...common, type: "identify", dedupKey: `${m.id}:who`, traits, context: { externalIds } });
        const came = code
          ? {}
          : {
              arrived: true,
              campaign: {
                source: "facebook",
                medium: ad ? "paid_social" : "social",
                ...(m.referral?.headline && { content: m.referral.headline.slice(0, 200) }),
              },
              ...(m.referral?.ctwa_clid &&
                timestamp && { clickIds: { ctwa_clid: m.referral.ctwa_clid }, clickSeen: { ctwa_clid: sent } }),
            };
        events.push({
          ...common,
          type: "track",
          event: s.event,
          // A code is the same lead however it is added. An ad's click is one lead, whatever is written after it.
          ...(code ? { dedupKey: `chat:${code}`, shared: true } : { dedupKey: `ad:${m.referral?.ctwa_clid ?? m.id}` }),
          ...(!code && ad?.source_id && { ad: { platform: "meta", id: ad.source_id } }),
          properties: {
            form: "WhatsApp",
            ...(code && { code }),
            ...(m.referral?.headline && { ad: m.referral.headline.slice(0, 200) }),
          },
          context: { traits, externalIds, ...came },
        });
      }
    }
    return events.length ? { events } : { ignored: "no code and no ad in it" };
  },
});
