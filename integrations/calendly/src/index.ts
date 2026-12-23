import { z } from "zod";
import { defineSource, eventSetting, type Plugin } from "@olanva/plugin-kit";

import { calendlyPeople } from "./people.js";

const settings = z.object({ event: eventSetting("Lead Created") });
export type Settings = z.infer<typeof settings>;

const calendly = defineSource<Settings>({
  name: "calendly",
  title: "Calendly",
  kind: "page",
  about: "Counts each booking made on your site",
  settings,
  secrets: [],
  guide: [
    "Put your calendar on your site with Calendly's own embed code. A link that opens calendly.com can't be counted.",
    "Calendly doesn't tell your site who booked. Connect Calendly, who booked too, and it does.",
  ],
});

export const olanva: Plugin = { sources: [calendly, calendlyPeople] };
