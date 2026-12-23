import type { Plugin } from "@olanva/plugin-kit";
import { hubspot, fixtures as hubspotFixtures } from "./hubspot/index.js";
import { hubspotForms } from "./hubspot-forms/index.js";
import { hubspot as hubspotSource } from "./hubspot-source/index.js";

// HubSpot: contacts and events in, CRM records read on a schedule, and its forms on the site. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = {
  destinations: [hubspot],
  sources: [hubspotSource, hubspotForms],
  fixtures: { hubspot: hubspotFixtures },
};
