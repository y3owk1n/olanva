import { z } from "zod";
import { defineSource, eventSetting, type Plugin } from "@olanva/plugin-kit";

import { typeformPeople } from "./people.js";

const settings = z.object({
  event: eventSetting("Lead Created"),
  form: z.string().trim().min(1).max(100).optional().meta({
    title: "Only this form",
    description: "Optional. Its id, the letters after /to/ in its link. Leave it out to count every form.",
  }),
});
export type Settings = z.infer<typeof settings>;

const typeform = defineSource<Settings>({
  name: "typeform",
  title: "Typeform",
  kind: "page",
  about: "Counts each form sent on your site",
  settings,
  secrets: [],
  guide: [
    "Put your form on your site with Typeform's own embed code. A link that opens typeform.com can't be counted.",
    "Typeform doesn't tell your site who sent it. Connect Typeform, who answered too, and it does.",
  ],
});

export const olanva: Plugin = { sources: [typeform, typeformPeople] };
