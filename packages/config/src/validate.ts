import { z } from "zod";
import type { DestinationModule } from "@fluxwren/destinations";
import { configSchema, type Config } from "./schema.js";

export type ConfigIssue = { path: string; message: string };

// Settings checked without the secrets, which come from the connection at send time.
const withoutSecrets = (module: DestinationModule<any>): z.ZodType =>
  module.settings instanceof z.ZodObject ? module.settings.partial(Object.fromEntries(module.secrets.map((s) => [s, true])) as Record<string, true>) : module.settings;

// A credential in a destination's settings, which every role can read (B124). A draft save refuses these.
export function credentialIssues(config: Config, catalogue: Record<string, DestinationModule<any>>): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  for (const [key, d] of Object.entries(config.destinations)) {
    const module = catalogue[d.module];
    if (!module) continue;
    for (const s of module.secrets) {
      if (s in d.settings) issues.push({ path: `destinations.${key}.settings.${s}`, message: "a secret belongs in the connection, not the config" });
    }
    const res = withoutSecrets(module).safeParse(d.settings);
    for (const i of res.success ? [] : res.error.issues) {
      // A module marks a credential check with params.credential.
      if (i.code === "custom" && i.params?.["credential"]) issues.push({ path: [`destinations.${key}.settings`, ...i.path].join("."), message: i.message });
    }
  }
  return issues;
}

// Everything publish checks (B38): the shape, each module's settings, and names that must exist.
export function validateConfig(
  body: unknown,
  ctx: { catalogue: Record<string, DestinationModule<any>>; sourceNames: readonly string[] },
): { ok: true; config: Config } | { ok: false; issues: ConfigIssue[] } {
  const parsed = configSchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) };
  }
  const config = parsed.data;
  const issues: ConfigIssue[] = [];
  for (const [key, d] of Object.entries(config.destinations)) {
    const module = ctx.catalogue[d.module];
    if (!module) {
      issues.push({ path: `destinations.${key}.module`, message: `no module named ${d.module}` });
      continue;
    }
    for (const s of module.secrets) {
      if (s in d.settings) issues.push({ path: `destinations.${key}.settings.${s}`, message: "a secret belongs in the connection, not the config" });
    }
    const res = withoutSecrets(module).safeParse(d.settings);
    if (!res.success) {
      for (const i of res.error.issues) issues.push({ path: [`destinations.${key}.settings`, ...i.path].join("."), message: i.message });
    }
    for (const [event, rule] of Object.entries(d.events ?? {})) {
      if (rule.path && rule.path !== "server" && !("browser" in module && (module as { browser?: unknown }).browser)) {
        issues.push({ path: `destinations.${key}.events.${event}.path`, message: `${module.title} has no browser part` });
      }
    }
  }
  for (const [event, p] of Object.entries(config.plan)) {
    if (p.routeFrom && !ctx.sourceNames.includes(p.routeFrom)) {
      issues.push({ path: `plan.${event}.routeFrom`, message: `no source named ${p.routeFrom}` });
    }
  }
  return issues.length ? { ok: false, issues } : { ok: true, config };
}
