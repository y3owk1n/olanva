import { z } from "zod";
import { configSchema, type AudienceRule, type Config } from "./schema.js";

// D44: one client's setup, to start another from. It is the config without anything that is that
// client's own: no keys, no account ids, no people. The same is taken out of a file on its way in,
// so one made by anyone can't bring any either.

export const SETUP_PARTS = ["tracking", "tools", "audiences", "consent", "page", "alerts"] as const;
export type SetupPart = (typeof SETUP_PARTS)[number];

const alert = z.object({
  name: z.string().trim().min(1).max(100),
  kind: z.enum(["dead", "volume"]),
  destination: z.string().max(63).optional(),
  event: z.string().max(200).optional(),
  window: z.string().regex(/^\d+(m|h|d)$/),
  threshold: z.number().int().min(0),
  direction: z.enum(["above", "below"]),
});
export type SetupAlert = z.infer<typeof alert>;

export const setupSchema = z.object({
  olanva: z.literal("setup"),
  version: z.literal(1),
  name: z.string().trim().min(1).max(100),
  kind: z.enum(["shop", "leads", "both"]),
  buyers: z.enum(["people", "companies", "both"]),
  config: configSchema,
  alerts: z.array(alert).max(200).default([]),
});
export type Setup = z.infer<typeof setupSchema>;

// What stayed behind, and why. here: the workspace has its own. tool: its tool isn't here.
// person: it names someone. fixed: a value typed in, which may be a client's own.
export type Left = { item: string; why: "here" | "tool" | "person" | "fixed" };

const PERSON = /[^\s"@]+@[^\s"@]+\.[a-z]{2,}|\+\d{8,15}\b/i;
const namesSomeone = (v: unknown) => PERSON.test(JSON.stringify(v));

// The audiences a rule is made of.
function within(rule: AudienceRule): string[] {
  if ("all" in rule) return rule.all.flatMap(within);
  if ("any" in rule) return rule.any.flatMap(within);
  if ("not" in rule) return within(rule.not);
  return "audience" in rule ? [rule.audience] : [];
}

const without = <T extends object, K extends keyof T>(o: T, ...keys: K[]): Omit<T, K> =>
  Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k as K))) as Omit<T, K>;

// The next client has other sites, so what was caught on one of this client's is caught on any.
function anySite(rules: Config["rules"]): Config["rules"] {
  const out: Config["rules"] = {};
  for (const [id, r] of Object.entries(rules)) {
    if (r.trigger.on === "dataLayer" || !r.trigger.url?.host) {
      out[id] = r;
      continue;
    }
    const { url, ...trigger } = r.trigger;
    const { host: _, ...rest } = url;
    if (Object.keys(rest).length) out[id] = { ...r, trigger: { ...r.trigger, url: rest } };
    else if (trigger.on !== "page") out[id] = { ...r, trigger };
  }
  return out;
}

export function bareSetup(s: Setup, parts: readonly SetupPart[] = SETUP_PARTS): { setup: Setup; left: Left[] } {
  const left: Left[] = [];
  const has = (p: SetupPart) => parts.includes(p);
  // Each entry that names nobody.
  const clean = <T>(section: string, from: Record<string, T>): Record<string, T> =>
    Object.fromEntries(
      Object.entries(from).filter(([k, v]) => {
        const someone = namesSomeone(k) || namesSomeone(v);
        if (someone) left.push({ item: `${section}.${k}`, why: "person" });
        return !someone;
      }),
    );
  const c = s.config;

  const rules = has("page") ? anySite(clean("rules", c.rules)) : {};
  // An event picked on the page has to be planned.
  const planned = has("tracking")
    ? c.plan
    : Object.fromEntries(Object.entries(c.plan).filter(([e]) => Object.values(rules).some((r) => r.event === e)));
  // The source an event waits for is this client's.
  const plan = clean(
    "plan",
    Object.fromEntries(Object.entries(planned).map(([e, p]) => [e, without(p, "routeFrom", "wait")])),
  );

  const consent = has("consent") ? c.consent : undefined;
  const purposes = new Set(["necessary", ...(consent?.purposes ?? ["analytics", "marketing", "personalization"])]);
  const destinations: Config["destinations"] = {};
  for (const [name, d] of has("tools") ? Object.entries(c.destinations) : []) {
    let fixed = false;
    const events =
      d.events &&
      Object.fromEntries(
        Object.entries(d.events).map(([e, r]) => {
          const fields = r.fields?.filter((f) => f.value === undefined && !namesSomeone(f));
          if (fields && fields.length < r.fields!.length) fixed = true;
          const { fields: _, ...rest } = r;
          return [e, { ...rest, ...(fields?.length && { fields }) }];
        }),
      );
    if (fixed) left.push({ item: `destinations.${name}`, why: "fixed" });
    // Its settings say which account, and its connection holds the key.
    destinations[name] = {
      module: d.module,
      settings: {},
      purposes: d.purposes.filter((p) => purposes.has(p)),
      enabled: d.enabled,
      ...(events && { events }),
    };
  }

  let audiences = has("audiences") ? clean("audiences", c.audiences) : {};
  // One made of another that stayed behind stays too.
  for (let before = -1; before !== Object.keys(audiences).length;) {
    before = Object.keys(audiences).length;
    audiences = Object.fromEntries(
      Object.entries(audiences).filter(([k, a]) => {
        const whole = within(a.rule).every((x) => audiences[x]);
        if (!whole) left.push({ item: `audiences.${k}`, why: "person" });
        return whole;
      }),
    );
  }
  audiences = Object.fromEntries(
    Object.entries(audiences).map(([k, a]) => [
      k,
      { ...a, destinations: a.destinations.filter((d) => destinations[d]) },
    ]),
  );

  const config: Config = {
    v: 1,
    plan,
    destinations,
    rules,
    rollups: has("tracking") || has("audiences") ? c.rollups : {},
    audiences,
    // Written for one client's own warehouse.
    traitQueries: {},
    ...(consent && { consent }),
    // Its sources and the values it ignores are its own.
    ...(consent && c.identity && { identity: { ...c.identity, blocklist: [], traits: {} } }),
  };
  const alerts = has("alerts")
    ? s.alerts.filter((a) => !a.destination || a.destination === "*" || c.destinations[a.destination])
    : [];
  return { setup: { ...without(s, "config", "alerts"), config, alerts }, left };
}

// A setup laid under what a workspace already has. What is there stays as it is.
export function withSetup(
  config: Config,
  setup: Setup,
  toolHere: (module: string) => boolean,
): { config: Config; left: Left[] } {
  const next = structuredClone(config);
  const left: Left[] = [];
  const add = <T>(section: "plan" | "destinations" | "rules" | "rollups" | "audiences", from: Record<string, T>) => {
    const into = next[section] as Record<string, T>;
    for (const [k, v] of Object.entries(from)) {
      if (Object.hasOwn(into, k)) left.push({ item: `${section}.${k}`, why: "here" });
      else into[k] = v;
    }
  };
  add("plan", setup.config.plan);
  for (const [k, d] of Object.entries(setup.config.destinations)) {
    if (!toolHere(d.module)) left.push({ item: `destinations.${k}`, why: "tool" });
    else add("destinations", { [k]: d });
  }
  add("rollups", setup.config.rollups);
  add("rules", setup.config.rules);
  add(
    "audiences",
    Object.fromEntries(
      Object.entries(setup.config.audiences).map(([k, a]) => [
        k,
        { ...a, destinations: a.destinations.filter((d) => next.destinations[d]) },
      ]),
    ),
  );
  for (const one of ["consent", "identity"] as const) {
    if (!setup.config[one]) continue;
    if (next[one]) left.push({ item: one, why: "here" });
    else Object.assign(next, { [one]: setup.config[one] });
  }
  return { config: next, left };
}
