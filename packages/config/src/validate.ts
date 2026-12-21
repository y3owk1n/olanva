import { z } from "zod";
import type { DestinationModule } from "@fluxwren/destinations";
import { policy, type Policy } from "@fluxwren/consent";
import { schemaIssue } from "./plan.js";
import { configSchema, type Config } from "./schema.js";

// The published consent and identity items, defaults filled in.
export const consentPolicy = (c: Config): Policy => policy(c.consent, c.identity);

// Every purpose the config names must be one it declares (or necessary).
function purposeIssues(config: Config): ConfigIssue[] {
  const p = consentPolicy(config);
  const known = new Set(["necessary", ...p.purposes]);
  const named: [string, string[]][] = [
    ["consent.gpc.deny", p.gpc.deny],
    ["identity.purpose", [p.identity.purpose]],
    ["identity.clickIds.purpose", [p.identity.clickIds.purpose]],
  ];
  const a = p.adapter;
  if ("map" in a) named.push(["consent.adapter.map", Object.keys(a.map)]);
  if (a.adapter === "gpp") named.push(["consent.adapter.optOut", a.optOut]);
  if (a.adapter === "none") named.push(["consent.adapter.granted", a.granted]);
  for (const [key, d] of Object.entries(config.destinations)) named.push([`destinations.${key}.purposes`, d.purposes]);
  return named.flatMap(([path, list]) =>
    list.filter((x) => !known.has(x)).map((x) => ({ path, message: `${x} is not a purpose this workspace lists. Add it under consent purposes first` })),
  );
}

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
    if (module.warehouse && d.events) issues.push({ path: `destinations.${key}.events`, message: "a warehouse takes every event its purposes allow, so it has no event rules" });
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
    const bad = p.properties && schemaIssue(p.properties);
    if (bad) issues.push({ path: `plan.${event}.properties`, message: bad });
    if (p.routeFrom && !ctx.sourceNames.includes(p.routeFrom)) {
      issues.push({ path: `plan.${event}.routeFrom`, message: `no source named ${p.routeFrom}` });
    }
  }
  // A codeless rule emits a planned event, so the plan checks it like any other (D24).
  for (const [id, r] of Object.entries(config.rules)) {
    if (!config.plan[r.event]) issues.push({ path: `rules.${id}.event`, message: `${r.event} is not in the tracking plan. Plan it first` });
  }
  issues.push(...purposeIssues(config));
  return issues.length ? { ok: false, issues } : { ok: true, config };
}
