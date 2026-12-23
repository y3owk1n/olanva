import { z } from "zod";
import { defineSource, eventSetting, type Plugin } from "@olanva/plugin-kit";

const settings = z.object({
  event: eventSetting("Lead Created"),
  form: z.string().trim().min(1).max(100).optional().meta({
    title: "Only this form",
    description: "Optional. Its id, the letters after /r/ in its link. Leave it out to count every form.",
  }),
});
export type Settings = z.infer<typeof settings>;

const tally = defineSource<Settings>({
  name: "tally",
  title: "Tally",
  kind: "page",
  about: "Counts each form sent on your site",
  settings,
  secrets: [],
  guide: [
    "Put your form on your site with Tally's own embed code. A link that opens tally.so can't be counted.",
    "An email or phone answer says who it was, for visitors who allow it.",
  ],
});

export const olanva: Plugin = { sources: [tally] };
