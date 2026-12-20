import type { DestinationModule } from "./module.js";
import { fixtures as webhookFixtures, webhook } from "./webhook/index.js";

export * from "./module.js";

// Every module a config can name, by its module name.
export const catalogue: Record<string, DestinationModule<any>> = {
  [webhook.name]: webhook,
};

// Input events and the exact payloads expected, per module (B39).
export const fixtures: Record<string, { name: string; settings: unknown; event: Record<string, unknown>; expected: unknown }[]> = {
  webhook: webhookFixtures,
};
