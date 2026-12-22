import type { Plugin } from "@fluxwren/plugin-kit";
import { hubspot, fixtures as hubspotFixtures } from "./hubspot/index.js";
import { hubspot as hubspotSource } from "./hubspot-source/index.js";

// HubSpot: contacts and events in, and CRM records read on a schedule. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [hubspot], sources: [hubspotSource], fixtures: { "hubspot": hubspotFixtures } };
