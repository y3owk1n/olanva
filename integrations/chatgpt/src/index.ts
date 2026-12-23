import type { Plugin } from "@olanva/plugin-kit";
import { chatgpt, fixtures as chatgptFixtures } from "./chatgpt/index.js";
import { chatgptSpend } from "./spend.js";

// ChatGPT Ads: the Conversions API and pixel, and what the ads cost. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = {
  destinations: [chatgpt],
  sources: [chatgptSpend],
  fixtures: { chatgpt: chatgptFixtures },
};
