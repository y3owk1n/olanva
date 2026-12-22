import type { Plugin } from "@olanva/plugin-kit";
import { posthog, fixtures as posthogFixtures } from "./posthog/index.js";

// PostHog product analytics, from the server or the page. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = { destinations: [posthog], fixtures: { "posthog": posthogFixtures } };
