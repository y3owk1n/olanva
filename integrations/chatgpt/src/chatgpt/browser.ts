import { loadScript, type BrowserPart } from "@olanva/plugin-kit/browser";
import { chatgptData, type ChatGptSettings } from "./map.js";

type Oaiq = ((...a: unknown[]) => void) & { q?: unknown[] };
const w = globalThis as unknown as { oaiq?: Oaiq };
const SCRIPT = "https://bzrcdn.openai.com/sdk/oaiq.min.js";

// The queue OpenAI's snippet makes, so calls before the script loads wait in it.
function oaiq(): Oaiq {
  if (w.oaiq) return w.oaiq;
  const q: Oaiq = function () {
    // eslint-disable-next-line prefer-rest-params
    q.q!.push(arguments);
  };
  q.q = [];
  return (w.oaiq = q);
}

// The ChatGPT pixel, sending only what Olanva routes to it, each event with the id the Conversions
// API also sends, so OpenAI counts it once (B40).
export const part: BrowserPart<ChatGptSettings> = {
  async load(s) {
    oaiq()("consent", true);
    oaiq()("init", { pixelId: s.pixelId });
    await loadScript(SCRIPT);
  },
  consent(allowed) {
    oaiq()("consent", allowed);
  },
  async send(event) {
    const x = chatgptData(event);
    if (!x) return;
    const gpc =
      (event["context"] as { consent?: { signals?: { gpc?: unknown } } } | undefined)?.consent?.signals?.gpc === true;
    oaiq()("measure", x.type, x.data, {
      event_id: event.messageId,
      ...(x.custom && { custom_event_name: x.custom }),
      ...(gpc && { opt_out: true }),
    });
  },
};
