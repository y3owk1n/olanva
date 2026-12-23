import { z } from "zod";
import { defineSource, eventSetting, type Plugin } from "@olanva/plugin-kit";

import { calcomPeople } from "./people.js";

const settings = z.object({
  event: eventSetting("Lead Created"),
  address: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => v.replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
    .pipe(z.string().regex(/^[a-z0-9.-]+\.[a-z]+$/, "an address such as cal.yourcompany.com"))
    .optional()
    .meta({
      title: "Your own Cal.com address",
      description: "Only if you run Cal.com yourself, such as cal.yourcompany.com.",
    }),
});
export type Settings = z.infer<typeof settings>;

const calcom = defineSource<Settings>({
  name: "calcom",
  title: "Cal.com",
  kind: "page",
  about: "Counts each booking made on your site",
  settings,
  secrets: [],
  guide: [
    "Put your calendar on your site with Cal.com's own embed code. A link that opens cal.com can't be counted.",
    "Cal.com doesn't tell your site who booked. Connect Cal.com, who booked too, and it does.",
  ],
});

export const olanva: Plugin = { sources: [calcom, calcomPeople] };
