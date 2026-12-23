import type { Plugin } from "@olanva/plugin-kit";
import { webhook, fixtures as webhookFixtures } from "./webhook/index.js";
import { anyWebhook } from "./any-webhook/index.js";
import { signedWebhook } from "./signed-webhook/index.js";

// Webhooks in and out: any endpoint, and requests from any service. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = {
  destinations: [webhook],
  sources: [anyWebhook, signedWebhook],
  fixtures: { webhook: webhookFixtures },
};
