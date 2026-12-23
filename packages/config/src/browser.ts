import { z } from "zod";
import type { DestinationModule } from "@olanva/destinations";
import { eventsOf } from "./rules.js";
import type { CodelessRule, Condition, Config } from "./schema.js";

// What a browser source's SDK needs to run destination parts on the page (D16).
// `all` sends every event, else `events` names them, "*" matching the rest.
export type BrowserDestination = {
  name: string;
  module: string;
  settings: unknown;
  purposes: string[];
  all: boolean;
  // false keeps "*" from sending one that is off or goes by the server alone.
  events: Record<string, { as?: string; when?: Condition } | false>;
  // Hosts the part uses, so the SDK can report a CSP violation on them (B133).
  hosts: string[];
  // The only sites it runs on (B343).
  sites?: string[];
  // Its script loads on every page it is allowed on (B368).
  early?: true;
};

export function browserPlan(config: Config, catalogue: Record<string, DestinationModule<any>>): BrowserDestination[] {
  const out: BrowserDestination[] = [];
  for (const [name, d] of Object.entries(config.destinations)) {
    const module = catalogue[d.module];
    if (!d.enabled || !module?.browser) continue;
    const sites = d.from?.flatMap((f) => (f.startsWith("site:") ? [f.slice(5)] : []));
    if (sites && !sites.length) continue;
    const onPage = (path: string | undefined) => (path ?? module.defaultPath) !== "server";
    const events: BrowserDestination["events"] = {};
    const chosen = eventsOf(d, module);
    const rest = chosen?.["*"];
    for (const [key, rule] of Object.entries(chosen ?? {}))
      if (rule.off || !onPage(rule.path)) {
        if (rest && !rest.off && onPage(rest.path)) events[key] = false;
      } else events[key] = { ...(rule.as && { as: rule.as }), ...(rule.when && { when: rule.when }) };
    const all = !chosen && onPage(undefined);
    if (!all && !Object.values(events).some(Boolean)) continue;
    const settings = readable(module, d.settings);
    // One that can't be asked right now is left out, and the rest of the page goes on (B287).
    if (!settings) continue;
    // Publish checks settings (B38), so a failure here is an older version. Leave it off the page.
    if (!settings.success) continue;
    const hosts = [...new Set(Object.values(cspOf(module, settings.data)).flat())];
    out.push({
      name,
      module: d.module,
      settings: settings.data,
      purposes: d.purposes,
      all,
      events,
      hosts,
      ...(sites && { sites }),
      ...(module.everyPage && { early: true as const }),
    });
  }
  return out;
}

function readable(module: DestinationModule<any>, settings: Record<string, unknown>) {
  try {
    return publicSettings(module, settings);
  } catch {
    return undefined;
  }
}

function cspOf(module: DestinationModule<any>, settings: unknown): Record<string, readonly string[]> {
  try {
    return (module.csp?.(settings) ?? {}) as Record<string, readonly string[]>;
  } catch {
    // A plugin that can't say leaves the page as it was.
    return {};
  }
}

// A destination's settings checked without its secrets, which never go on a page or into a
// preview. map never reads a secret, so these are enough to map with.
export function publicSettings(module: DestinationModule<any>, settings: Record<string, unknown>) {
  const rest = Object.fromEntries(Object.entries(settings).filter(([k]) => !module.secrets.includes(k)));
  const schema = module.settings;
  if (!(schema instanceof z.ZodObject)) return schema.safeParse(rest);
  const shape = Object.fromEntries(Object.entries(schema.shape).filter(([k]) => !module.secrets.includes(k)));
  return z.object(shape).safeParse(rest);
}

// The published codeless rules a page runs (D24). Draft rules never reach a page (B162).
export function pageRules(config: Config): (CodelessRule & { id: string })[] {
  return Object.entries(config.rules)
    .filter(([, r]) => r.enabled)
    .map(([id, r]) => ({ id, ...r }));
}
