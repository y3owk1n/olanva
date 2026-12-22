import type { Plugin } from "@fluxwren/plugin-kit";
import { amplitude, fixtures as amplitudeFixtures } from "./amplitude/index.js";

// Amplitude product analytics. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [amplitude], fixtures: { "amplitude": amplitudeFixtures } };
