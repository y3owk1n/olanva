import { z } from "zod";
import type { DestinationModule } from "@olanva/destinations";
import { policy, type Policy } from "@olanva/consent";
import { schemaIssue } from "./plan.js";
import { configSchema, type AudienceRule, type Config } from "./schema.js";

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
    list
      .filter((x) => !known.has(x))
      .map((x) => ({
        path,
        message: `${x} is not a purpose this workspace lists. Add it under consent purposes first`,
      })),
  );
}

export type ConfigIssue = { path: string; message: string };

// Settings checked without the secrets, which come from the connection at send time.
const withoutSecrets = (module: DestinationModule<any>): z.ZodType =>
  module.settings instanceof z.ZodObject
    ? module.settings.partial(Object.fromEntries(module.secrets.map((s) => [s, true])) as Record<string, true>)
    : module.settings;

// B293: what a destination still lacks before it can go live, as the names people see. Any of its
// secrets that has to be there comes with a connection.
export function unfinished(d: Config["destinations"][string], module: DestinationModule<any> | undefined): string[] {
  if (!module || !(module.settings instanceof z.ZodObject)) return [];
  const missing = Object.entries(module.settings.shape as Record<string, z.ZodType>).filter(
    ([k, s]) => !(k in d.settings) && !(module.secrets.includes(k) && d.connection) && !s.safeParse(undefined).success,
  );
  return missing.map(
    ([k, s]) => (z.toJSONSchema(s, { io: "input", unrepresentable: "any" }) as { title?: string }).title ?? k,
  );
}

// A credential in a destination's settings, which every role can read (B124). A draft save refuses these.
export function credentialIssues(config: Config, catalogue: Record<string, DestinationModule<any>>): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  for (const [key, d] of Object.entries(config.destinations)) {
    const module = catalogue[d.module];
    if (!module) continue;
    for (const s of module.secrets) {
      if (s in d.settings)
        issues.push({
          path: `destinations.${key}.settings.${s}`,
          message: "a secret belongs in the connection, not the config",
        });
    }
    const res = withoutSecrets(module).safeParse(d.settings);
    for (const i of res.success ? [] : res.error.issues) {
      // A module marks a credential check with params.credential.
      if (i.code === "custom" && i.params?.["credential"])
        issues.push({ path: [`destinations.${key}.settings`, ...i.path].join("."), message: i.message });
    }
  }
  return issues;
}

// The leaves of a rule, each with its path.
function* leaves(rule: AudienceRule, path: string): Generator<[AudienceRule, string]> {
  if ("all" in rule) for (const [i, r] of rule.all.entries()) yield* leaves(r, `${path}.all.${i}`);
  else if ("any" in rule) for (const [i, r] of rule.any.entries()) yield* leaves(r, `${path}.any.${i}`);
  else if ("not" in rule) yield* leaves(rule.not, `${path}.not`);
  else yield [rule, path];
}

// D25, B117, B118: names that exist, windows within the lookback, no audience inside itself.
function audienceIssues(
  config: Config,
  catalogue: Record<string, DestinationModule<any>>,
  rollupDays: number,
): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const uses = new Map<string, string[]>();
  for (const [key, a] of Object.entries(config.audiences)) {
    const named: string[] = [];
    for (const [leaf, path] of leaves(a.rule, `audiences.${key}.rule`)) {
      if ("audience" in leaf) {
        if (!config.audiences[leaf.audience])
          issues.push({ path: `${path}.audience`, message: `no audience named ${leaf.audience}` });
        named.push(leaf.audience);
      } else if ("event" in leaf) {
        if (leaf.days > rollupDays)
          issues.push({
            path: `${path}.days`,
            message: `at most ${rollupDays} days, the lookback events are kept for`,
          });
        for (const p of Object.keys(leaf.where ?? {}))
          if (!config.rollups[leaf.event]?.includes(p))
            issues.push({
              path: `${path}.where.${p}`,
              message: `${p} is not a property ${leaf.event} is counted by. Add it under rollups first`,
            });
      }
    }
    uses.set(key, named);
    for (const [i, d] of a.destinations.entries()) {
      const dest = config.destinations[d];
      if (!dest) issues.push({ path: `audiences.${key}.destinations.${i}`, message: `no destination named ${d}` });
      else if (!catalogue[dest.module]?.audience)
        issues.push({ path: `audiences.${key}.destinations.${i}`, message: `${d} does not take audiences` });
    }
  }
  // An audience reached again from itself.
  const inside = (from: string, seen: Set<string>): boolean =>
    (uses.get(from) ?? []).some((n) => seen.has(n) || inside(n, new Set([...seen, n])));
  for (const key of uses.keys())
    if (inside(key, new Set([key])))
      issues.push({
        path: `audiences.${key}.rule`,
        message: "an audience cannot include itself, even through another audience",
      });
  // B112: members are sent only with each listed purpose granted, so none listed would send everyone.
  for (const [key, d] of Object.entries(config.destinations))
    if (catalogue[d.module]?.audience && !d.purposes.length)
      issues.push({
        path: `destinations.${key}.purposes`,
        message: "an audience destination needs a purpose its members grant, such as marketing",
      });
  for (const [key, q] of Object.entries(config.traitQueries)) {
    const dest = config.destinations[q.warehouse];
    if (!dest || !catalogue[dest.module]?.warehouse?.query)
      issues.push({
        path: `traitQueries.${key}.warehouse`,
        message: `no warehouse named ${q.warehouse} that answers queries`,
      });
  }
  return issues;
}

// Everything publish checks (B38): the shape, each module's settings, and names that must exist.
// rollupDays is the lookback (OLANVA_ROLLUP_DAYS), 90 by default.
export function validateConfig(
  body: unknown,
  ctx: { catalogue: Record<string, DestinationModule<any>>; sourceNames: readonly string[]; rollupDays?: number },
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
    if (module.warehouse && d.events)
      issues.push({
        path: `destinations.${key}.events`,
        message: "a warehouse takes every event its purposes allow, so it has no event rules",
      });
    if (module.audience && !module.server && d.events)
      issues.push({
        path: `destinations.${key}.events`,
        message: "an audience destination takes audiences, not events",
      });
    for (const s of module.secrets) {
      if (s in d.settings)
        issues.push({
          path: `destinations.${key}.settings.${s}`,
          message: "a secret belongs in the connection, not the config",
        });
    }
    const res = withoutSecrets(module).safeParse(d.settings);
    if (!res.success) {
      for (const i of res.error.issues)
        issues.push({ path: [`destinations.${key}.settings`, ...i.path].join("."), message: i.message });
    }
    for (const [event, rule] of Object.entries(d.events ?? {})) {
      if (rule.path && rule.path !== "server" && !("browser" in module && (module as { browser?: unknown }).browser)) {
        issues.push({
          path: `destinations.${key}.events.${event}.path`,
          message: `${module.title} has no browser part`,
        });
      }
      if (rule.path === "both" && module.pairs && !module.pairs.includes(event))
        issues.push({
          path: `destinations.${key}.events.${event}.path`,
          message: `${module.title} would count this twice. Send it from the browser or from the server`,
        });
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
    if (!config.plan[r.event])
      issues.push({ path: `rules.${id}.event`, message: `${r.event} is not in the tracking plan. Plan it first` });
  }
  issues.push(...purposeIssues(config));
  issues.push(...audienceIssues(config, ctx.catalogue, ctx.rollupDays ?? 90));
  return issues.length ? { ok: false, issues } : { ok: true, config };
}
