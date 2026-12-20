import type { SourceModule } from "./module.js";
import { signedWebhook } from "./webhook/index.js";

export * from "./module.js";
export { hmac } from "./sign.js";

// Every source connector, by name (D27).
export const connectors: Record<string, SourceModule<any>> = { "signed-webhook": signedWebhook };
