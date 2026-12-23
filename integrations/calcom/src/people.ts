import { z } from "zod";
import { defineSource, eventSetting, hmac, same, text } from "@olanva/plugin-kit";

// Who made a booking, which Cal.com's embed doesn't say on the page. From Cal.com's own code
// (calcom/cal.com, packages/features/webhooks/lib/sendPayload.ts, read 2026-12-23). Not verified against a live account.
const settings = z.object({ event: eventSetting("Lead Created") });
type Person = { email?: unknown; name?: unknown; phoneNumber?: unknown };

export const calcomPeople = defineSource({
  name: "calcom-people",
  title: "Cal.com, who booked",
  kind: "webhook",
  about: "Adds the name and email of each person who books, on your site or not",
  settings,
  secrets: ["signingSecret"],
  guide: [
    "Make up a secret, any long word. You type the same one in both places.",
    "Connect here first. The next page shows this source's address.",
    "In Cal.com, open Settings, Developer, Webhooks, and add one with that address and the secret. Leave Booking created on, and the payload as it is.",
    "With Cal.com connected too, a booking made on your site is the same lead, with the visit that brought it. Pick the same event for both.",
  ],
  verify(h, _s, secrets) {
    const secret = secrets["signingSecret"];
    if (!secret) return "no secret saved";
    const sent = h.header("x-cal-signature-256");
    // What Cal.com sends when its webhook has no secret.
    if (!sent || sent === "no-secret-provided") return "unsigned";
    return same(sent.toLowerCase(), hmac(secret, h.raw, "hex")) ? undefined : "bad signature";
  },
  hook(h, s) {
    let body: {
      triggerEvent?: string;
      createdAt?: string;
      payload?: {
        uid?: unknown;
        type?: unknown;
        attendees?: Person[];
        smsReminderNumber?: unknown;
        rescheduleUid?: unknown;
      };
    };
    try {
      body = JSON.parse(h.body);
    } catch {
      return { rejected: "body is not JSON" };
    }
    const p = body.payload ?? {};
    if (body.triggerEvent !== "BOOKING_CREATED") return { ignored: "not a new booking" };
    if (p.rescheduleUid) return { ignored: "the same booking at another time" };
    const uid = text(p.uid);
    if (!uid) return { rejected: "a booking with no id" };
    const who = p.attendees?.[0];
    const [firstName, ...rest] = (text(who?.name) ?? "").split(" ");
    const traits = Object.fromEntries(
      Object.entries({
        email: text(who?.email),
        phone: text(who?.phoneNumber) ?? text(p.smsReminderNumber),
        firstName,
        lastName: rest.join(" "),
      }).filter(([, v]) => v),
    );
    const at = Date.parse(body.createdAt ?? "");
    return {
      events: [
        {
          type: "track",
          event: s.event,
          dedupKey: uid,
          shared: true,
          ...(!Number.isNaN(at) && { timestamp: new Date(at).toISOString() }),
          properties: { form: text(p.type) ?? "Cal.com" },
          context: { traits },
        },
      ],
    };
  },
});
