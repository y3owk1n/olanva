import { z } from "zod";
import { defineSource, eventSetting, type Plugin } from "@olanva/plugin-kit";

const settings = z.object({
  event: eventSetting("WhatsApp Opened", "A tap counts as"),
  hello: z.string().trim().min(1).max(300).default("Hi! I have a question.").meta({ title: "First message", description: "Used where a WhatsApp link on your site has no message of its own. Visitors can change it before they send." }),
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
  guide: [
    "Nothing changes on your site. A tap on any WhatsApp link there adds a short code to the message, such as (Ref K7P2Q).",
    "When someone writes and is worth following up, open Leads, choose Add from a chat and type the code. Olanva then knows which visit and ad brought them.",
  ],
});

export const olanva: Plugin = { sources: [whatsapp] };
