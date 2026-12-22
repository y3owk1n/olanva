import type { Plugin } from "@olanva/plugin-kit";
import { amplitude, fixtures as amplitudeFixtures } from "./amplitude/index.js";

// Amplitude product analytics. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = { destinations: [amplitude], fixtures: { "amplitude": amplitudeFixtures } };
