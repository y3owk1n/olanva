import { z } from "zod";
import { defineSource, eventSetting, type Plugin } from "@olanva/plugin-kit";

const settings = z.object({ event: eventSetting("Lead Created") });
export type Settings = z.infer<typeof settings>;

const wordpressForms = defineSource<Settings>({
  name: "wordpress-forms",
  title: "WordPress forms",
  kind: "page",
  about: "Counts each form sent with Contact Form 7, Gravity Forms, WPForms or Elementor",
  settings,
  secrets: [],
  tryIt: "Send one of your forms.",
  guide: [
    "It counts a form once your site says it was sent, so one with a mistake in it or taken for spam isn't a lead.",
    "The form has to send without the page loading again, which each of these plugins calls AJAX. For Gravity Forms, turn it on where the form is placed. A form that opens a thank you page instead can be counted by that page, under Tracking.",
    "If you count forms under Tracking too, take that one off, or each counts twice.",
  ],
});

export const olanva: Plugin = { sources: [wordpressForms] };
