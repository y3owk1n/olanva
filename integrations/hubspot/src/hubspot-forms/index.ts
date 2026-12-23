import { z } from "zod";
import { defineSource, eventSetting } from "@olanva/plugin-kit";

const settings = z.object({
  event: eventSetting("Lead Created"),
  form: z.string().trim().min(1).max(100).optional().meta({
    title: "Only this form",
    description: "Optional. Its formId in the form's embed code. Leave it out to count every form.",
  }),
});
export type Settings = z.infer<typeof settings>;

export const hubspotForms = defineSource<Settings>({
  name: "hubspot-forms",
  title: "HubSpot forms",
  kind: "page",
  about: "Counts each form sent on your site",
  settings,
  secrets: [],
  guide: [
    "Put your form on your site with HubSpot's own embed code.",
    "An email, phone or name in the form says who it was, for visitors who allow it.",
  ],
});
