import { z } from "zod";
import { colourSetting, defineSource, eventSetting, type Plugin } from "@olanva/plugin-kit";

const words = (title: string, fallback: string, max = 60) =>
  z.string().trim().min(1).max(max).default(fallback).meta({ title });
const settings = z.object({
  after: eventSetting("Order Completed", "Ask after"),
  page: z.string().trim().max(200).optional().meta({
    title: "Or on this page",
    description:
      "Optional. Part of the address of your thank you page, such as /thank-you, for when your site doesn't tell of the order itself.",
  }),
  show: z.enum(["Olanva's card", "My site's own design"]).default("Olanva's card").meta({
    title: "Shown as",
    description:
      "For a design of your own, give your developer the code on this page. The words below still come from here.",
  }),
  question: words("Question", "How did you first hear about us?", 120),
  answers: z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .default("Google\nInstagram or Facebook\nTikTok\nYouTube\nA friend\nA podcast")
    .meta({
      title: "Answers",
      description:
        "One on each line, up to eight. They are shown in a new order each time, so the first isn't picked for being first.",
      lines: true,
    }),
  other: words("Words for anything else", "Something else"),
  thanks: words("Words for thank you", "Thank you!"),
  colour: colourSetting("#2f2428", "Button colour"),
  corner: z
    .enum(["Bottom right", "Bottom left"])
    .default("Bottom right")
    .meta({ title: "Corner", description: "Pick the one your chat button isn't in." }),
  look: z.enum(["Light", "Dark", "Same as the visitor's device"]).default("Light").meta({ title: "Light or dark" }),
});
export type Settings = z.infer<typeof settings>;

const howHeard = defineSource<Settings>({
  name: "how-heard",
  title: "How did you hear about us?",
  kind: "page",
  about: "Asks buyers right after they buy, to set beside what their clicks say",
  settings,
  secrets: [],
  ownCode: `olanva.plugin("how-heard", (heard) => {
  // Called when it is time to ask, once for each browser.
  heard.onAsk(() => {
    // Show heard.question and heard.answers in your own design.
    // Then call heard.answer("A podcast"), or heard.close().
  });
});`,
  tryIt:
    "Buy something on your site, or open the thank you page you gave. The card shows then, and not before. Each browser is asked once, so use a private window to see it again.",
  guide: [
    "A small card asks one question in the corner of the page, once. Buyers can close it.",
    "Performance then shows what they said beside what their clicks say. Clicks miss podcasts, creators and friends.",
  ],
});

export const olanva: Plugin = { sources: [howHeard] };
