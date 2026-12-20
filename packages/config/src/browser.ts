import type { DestinationModule } from "@fluxwren/destinations";
import type { Config } from "./schema.js";

// What a browser source's SDK needs to run destination parts on the page (D16).
// `all` sends every event, else `events` names them, "*" matching the rest.
export type BrowserDestination = {
  name: string;
  module: string;
  settings: unknown;
  purposes: string[];
  all: boolean;
  events: Record<string, { as?: string }>;
};

export function browserPlan(config: Config, catalogue: Record<string, DestinationModule<any>>): BrowserDestination[] {
  const out: BrowserDestination[] = [];
  for (const [name, d] of Object.entries(config.destinations)) {
    const module = catalogue[d.module];
    if (!d.enabled || !module?.browser) continue;
    const onPage = (path: string | undefined) => (path ?? module.defaultPath) !== "server";
    const events: Record<string, { as?: string }> = {};
    for (const [key, rule] of Object.entries(d.events ?? {})) if (onPage(rule.path)) events[key] = rule.as ? { as: rule.as } : {};
    const all = !d.events && onPage(undefined);
    if (!all && Object.keys(events).length === 0) continue;
    const settings = module.settings.safeParse(d.settings);
    // Publish checks settings (B38), so a failure here is an older version. Leave it off the page.
    if (!settings.success) continue;
    out.push({ name, module: d.module, settings: settings.data, purposes: d.purposes, all, events });
  }
  return out;
}
