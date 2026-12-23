import { z } from "zod";
import { defineSource, eventSetting, type Plugin } from "@olanva/plugin-kit";
import { whatsappBusiness } from "./business.js";
import { fixtures as resultsFixtures, whatsappResults } from "./results.js";

const settings = z.object({
  event: eventSetting("WhatsApp Opened", "A tap counts as"),
  hello: z.string().trim().min(1).max(300).default("Hi! I have a question.").meta({
    title: "First message",
    description:
      "Used where a WhatsApp link on your site has no message of its own. Visitors can change it before they send.",
  }),
});
export type Settings = z.infer<typeof settings>;

const whatsapp = defineSource<Settings>({
  name: "whatsapp",
  title: "WhatsApp",
  kind: "page",
  about: "Ties each chat to the visit and ad it came from",
  settings,
  secrets: [],
  codes: true,
  ownCode: `olanva.plugin("whatsapp", (chat) => {
  // Links need nothing. This is for a QR code or a button that isn't a link.
  const address = chat.link("https://wa.me/60123456789");
  // Call chat.opened() when they open it.
});`,
  tryIt:
    "Tap a WhatsApp link on your site. The message ends with a code. Olanva adds no button, so your site needs a link such as https://wa.me/60123456789.",
  guide: [
    "Nothing changes on your site. A tap on any WhatsApp link there adds a short code to the message, such as (Ref K7P2Q).",
    "When someone writes and is worth following up, open Leads, choose Add from a chat and type the code. Olanva then knows which visit and ad brought them. With WhatsApp Business connected too, this happens by itself.",
  ],
});

export const olanva: Plugin = {
  sources: [whatsapp, whatsappBusiness],
  destinations: [whatsappResults],
  fixtures: { "whatsapp-results": resultsFixtures },
};
