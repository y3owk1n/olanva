import { z } from "zod";
import { colourSetting, defineSource, type Plugin } from "@olanva/plugin-kit";

const words = (title: string, fallback: string, max = 60) =>
  z.string().trim().min(1).max(max).default(fallback).meta({ title });
const settings = z.object({
  show: z.enum(["Olanva's banner", "My site's own design"]).default("Olanva's banner").meta({
    title: "Shown as",
    description:
      "For a design of your own, give your developer the code on this page. The words below still come from here.",
  }),
  title: words("Heading", "Your choice on cookies", 80),
  message: words(
    "Message",
    "We'd like to count visits and show you ads that fit. It's up to you, and you can change it at any time.",
    600,
  ),
  accept: words("Button to allow all", "Allow all"),
  refuse: words("Button to refuse all", "Refuse all"),
  choose: words("Button to choose", "Choose"),
  save: words("Button to keep a choice", "Keep my choice"),
  policy: z
    .string()
    .trim()
    .max(500)
    .regex(/^(https?:\/\/.*|\/.*)?$/, "an address that starts with https:// or /")
    .optional()
    .meta({
      title: "Your privacy page",
      description: "Optional. Its address, such as /privacy. Most laws ask for one.",
    }),
  policyWords: words("Words for its link", "Privacy policy"),
  names: z.string().trim().max(2000).optional().meta({
    title: "Your own words for each choice",
    description:
      "Optional, for another language or a choice you added. One on each line, as in marketing: Ads, so what you see fits you. Use necessary for the one that is always on.",
    lines: true,
  }),
  place: z.enum(["Bottom left", "Bottom right", "Across the bottom"]).default("Bottom left").meta({ title: "Place" }),
  colour: colourSetting("#2f2428", "Button colour"),
  look: z.enum(["Light", "Dark", "Same as the visitor's device"]).default("Light").meta({ title: "Light or dark" }),
  reopen: z.enum(["A small button in the corner", "A link I add myself"]).default("A small button in the corner").meta({
    title: "Changing their mind",
    description:
      "It has to be as easy as saying yes. A link to #cookie-choices anywhere on your site opens the choices, such as one at the foot of each page.",
  }),
  again: z.enum(["6 months", "12 months"]).default("6 months").meta({ title: "Ask again after" }),
});
export type Settings = z.infer<typeof settings>;

const banner = defineSource<Settings>({
  name: "consent-banner",
  title: "Consent banner",
  kind: "page",
  asksConsent: true,
  about: "Asks visitors what they allow, when you have no banner yet",
  settings,
  secrets: [],
  ownCode: `olanva.plugin("consent-banner", (consent) => {
  // Called when it is time to ask, and when someone wants to change their choice.
  consent.onAsk(() => {
    // Show consent.choices, each with a name and what it is for, in your own design.
    // consent.answer is what they allowed before, if they were asked.
    // Then call consent.choose(["analytics"]), or consent.choose([]) to refuse all.
  });
});`,
  tryIt: "Open your site in a private window. Each browser is asked once, and again when your list of choices grows.",
  guide: [
    "Use it only when your site has no banner. If it has one, pick that under Consent.",
    "It holds back what goes through Olanva by itself. For any other script on your site, such as a chat or a video, ask your developer to mark it, as the page of this source shows.",
    "Which words and choices the law asks for depends on where your visitors are. Check yours with someone who knows it.",
  ],
});

export const olanva: Plugin = { sources: [banner] };
