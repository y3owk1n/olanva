import { z } from "zod";

// The stored config (prd/architecture.md, Config). Strict, so a typo is an error, not a silent no-op.

const duration = z.string().regex(/^\d+(s|m|h|d)$/, "a duration such as 30s, 10m, 2h or 7d");

// Mapping overrides (D21): a closed shape, so it can be checked, diffed and previewed (B138).
const scalar = z.union([z.string().max(500), z.number(), z.boolean()]);
// An event path: a field of the event, such as properties.total or context.page.url.
const eventPath = z
  .string()
  .regex(
    /^(properties|traits|context|userId|anonymousId|event|name|timestamp|messageId)(\.[\w$-]{1,100}){0,6}$/,
    "an event field, such as properties.total or traits.email",
  );
// A vendor payload field, such as custom_data.value. Digits index a list.
const vendorPath = z
  .string()
  .regex(/^[\w$-]{1,100}(\.[\w$-]{1,100}){0,6}$/, "a vendor field, such as custom_data.value")
  .refine(
    (p) => !p.split(".").some((k) => k === "__proto__" || k === "constructor" || k === "prototype"),
    "a vendor field, such as custom_data.value",
  );

const condition = z.discriminatedUnion("op", [
  z.strictObject({ path: eventPath, op: z.literal("equals"), value: scalar }),
  z.strictObject({ path: eventPath, op: z.literal("in"), values: z.array(scalar).min(1).max(100) }),
  z.strictObject({ path: eventPath, op: z.literal("exists") }),
  z.strictObject({ path: eventPath, op: z.literal("missing") }),
]);

const transform = z.discriminatedUnion("op", [
  z.strictObject({ op: z.enum(["lowercase", "uppercase", "trim", "toNumber", "toString"]) }),
  z.strictObject({ op: z.literal("multiply"), by: z.number().finite() }),
  z.strictObject({
    op: z.literal("divide"),
    by: z
      .number()
      .finite()
      .refine((n) => n !== 0, "not zero"),
  }),
  z.strictObject({ op: z.literal("round"), digits: z.int().min(0).max(6).default(0) }),
  z.strictObject({ op: z.literal("default"), value: scalar }),
  z.strictObject({ op: z.literal("join"), separator: z.string().max(10).default(",") }),
  // An item field of products[], as a list.
  z.strictObject({ op: z.literal("pick"), field: z.string().regex(/^[\w$-]{1,100}$/) }),
]);

const fieldRule = z
  .strictObject({
    to: vendorPath,
    from: eventPath.optional(),
    value: scalar.optional(),
    transforms: z.array(transform).max(10).optional(),
    when: condition.optional(),
  })
  .refine((r) => (r.from === undefined) !== (r.value === undefined), {
    message: "either from or value",
    path: ["from"],
  });

const eventRule = z.strictObject({
  // Never sent here, while "*" sends the rest (B262).
  off: z.literal(true).optional(),
  path: z.enum(["server", "browser", "both"]).optional(),
  as: z.string().min(1).max(200).optional(),
  // Sent only when this holds. Otherwise skipped with reason condition.
  when: condition.optional(),
  // Server payload fields set after the module's map and before hashing (D21).
  fields: z.array(fieldRule).max(50).optional(),
});

export type Condition = z.infer<typeof condition>;
export type FieldRule = z.infer<typeof fieldRule>;
export type EventRule = z.infer<typeof eventRule>;

const destination = z.strictObject({
  module: z.string().min(1),
  connection: z.string().min(1).optional(),
  settings: z.record(z.string(), z.unknown()).default({}),
  purposes: z.array(z.string().min(1)).default([]),
  enabled: z.boolean().default(true),
  events: z.record(z.string().min(1), eventRule).optional(),
  // Only what comes from these, as site:shop.example or source:<name>. Absent is everywhere (D62).
  from: z
    .array(
      z
        .string()
        .regex(/^(site|source):.+$/)
        .max(300),
    )
    .min(1)
    .max(200)
    .optional(),
});

// The JSON Schema keywords a plan accepts. No $ref, and no pattern, since a
// marketer's regex would run in the collector.
const JSON_TYPES = ["string", "number", "integer", "boolean", "object", "array", "null"] as const;
export type JsonSchema = {
  $schema?: string | undefined;
  title?: string | undefined;
  description?: string | undefined;
  type?: (typeof JSON_TYPES)[number] | (typeof JSON_TYPES)[number][] | undefined;
  properties?: Record<string, JsonSchema> | undefined;
  required?: string[] | undefined;
  additionalProperties?: boolean | undefined;
  items?: JsonSchema | undefined;
  enum?: (string | number | boolean | null)[] | undefined;
  const?: string | number | boolean | null | undefined;
  anyOf?: JsonSchema[] | undefined;
  format?: "email" | "uri" | "date-time" | "date" | "uuid" | undefined;
  minimum?: number | undefined;
  maximum?: number | undefined;
  minLength?: number | undefined;
  maxLength?: number | undefined;
  minItems?: number | undefined;
  maxItems?: number | undefined;
};
const primitive = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);
const count = z.number().int().min(0);
export const jsonSchema: z.ZodType<JsonSchema> = z.lazy(() =>
  z.strictObject({
    $schema: z.string().optional(),
    title: z.string().max(200).optional(),
    description: z.string().max(2000).optional(),
    type: z.union([z.enum(JSON_TYPES), z.array(z.enum(JSON_TYPES)).min(1)]).optional(),
    properties: z.record(z.string().min(1).max(100), jsonSchema).optional(),
    required: z.array(z.string()).optional(),
    additionalProperties: z.boolean().optional(),
    items: jsonSchema.optional(),
    enum: z.array(primitive).min(1).max(500).optional(),
    const: primitive.optional(),
    anyOf: z.array(jsonSchema).min(1).max(20).optional(),
    format: z.enum(["email", "uri", "date-time", "date", "uuid"]).optional(),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
    minLength: count.optional(),
    maxLength: count.optional(),
    minItems: count.optional(),
    maxItems: count.optional(),
  }),
);

const planEntry = z.strictObject({
  // A conversion event is a protected item under approvals (D23).
  conversion: z.boolean().optional(),
  routeFrom: z.string().min(1).optional(),
  wait: duration.optional(),
  onViolation: z.enum(["flag", "block"]).optional(),
  // The event's properties, as a JSON Schema object.
  properties: jsonSchema.refine((s) => s.type === "object", "an object schema, with type object").optional(),
  // Only on the "*" entry: what happens to a track event the plan does not name (B61).
  unplanned: z.enum(["allow", "flag", "block"]).optional(),
  // Fields kept encrypted in the raw log, beyond email, phone, name, address and IP (B93). On
  // "*" they count for every event, which is where identify traits go.
  personal: z
    .array(
      z
        .string()
        .regex(
          /^(properties|traits|context\.traits)\.[A-Za-z0-9_$-]{1,100}$/,
          "a path under properties, traits or context.traits, such as properties.shipping_address",
        ),
    )
    .max(100)
    .optional(),
});

const purpose = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "lowercase letters, digits and _");
const purposeMap = <T extends z.ZodType>(id: T) => z.record(purpose, z.array(id).min(1));

const adapter = z.discriminatedUnion("adapter", [
  z.strictObject({ adapter: z.literal("tcf"), map: purposeMap(z.int().min(1).max(24)) }),
  z.strictObject({
    adapter: z.literal("gpp"),
    map: purposeMap(z.int().min(1).max(24)),
    optOut: z.array(purpose).default(["marketing"]),
  }),
  z.strictObject({
    adapter: z.literal("gcm"),
    map: purposeMap(
      z.enum([
        "ad_storage",
        "analytics_storage",
        "ad_user_data",
        "ad_personalization",
        "functionality_storage",
        "personalization_storage",
        "security_storage",
      ]),
    ),
  }),
  z.strictObject({ adapter: z.literal("onetrust"), map: purposeMap(z.string().min(1).max(40)) }),
  z.strictObject({
    adapter: z.literal("cookiebot"),
    map: purposeMap(z.enum(["preferences", "statistics", "marketing"])),
  }),
  z.strictObject({ adapter: z.literal("api") }),
  z.strictObject({ adapter: z.literal("none"), granted: z.array(purpose).default([]) }),
]);

// necessary is always granted, so it is never listed (prd/architecture.md, Config).
const consent = z.strictObject({
  purposes: z
    .array(purpose.refine((p) => p !== "necessary", "necessary is always granted, so it is not listed"))
    .default(["analytics", "marketing", "personalization"]),
  adapter,
  gpc: z.strictObject({ deny: z.array(purpose) }).default({ deny: ["marketing"] }),
});

// D13: identifier types. The four built in, plus a CRM's own (context.externalIds), such as hubspot_id.
const idType = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "lowercase letters, digits and _");
const identity = z.strictObject({
  purpose: purpose.default("analytics"),
  clickIds: z
    .strictObject({
      purpose: purpose.default("marketing"),
      param: z
        .string()
        .regex(/^[A-Za-z0-9_.-]{1,40}$/)
        .optional(),
    })
    .default({ purpose: "marketing" }),
  // The most identifiers of a type one profile may have. Unlisted types take ID_LIMITS.
  limits: z.record(idType, z.int().min(1).max(10_000)).default({}),
  // Which identifier an event resolves by when links are refused. Unlisted types follow, in DEFAULT_PRIORITY order.
  priority: z.array(idType).max(20).default([]),
  // Values that never link anything, of any type (B73), besides JUNK_IDS.
  blocklist: z.array(z.string().min(1).max(320)).max(1000).default([]),
  // B75: sources whose value of a trait wins over later values from others, first first.
  traits: z.record(z.string().min(1).max(100), z.array(z.string().min(1).max(100)).min(1).max(20)).default({}),
});

// Codeless events (D24): a trigger on the page emits a planned event, with properties read by
// extractors. Never what a visitor types (B161), so no selector aims at a form field and no
// extractor reads a value attribute. The SDK checks the element it lands on as well.
const FIELD = /(^|[\s>+~,(])(input|textarea|select|option)(?![\w-])/i;
const selector = z
  .string()
  .min(1)
  .max(500)
  .refine((s) => !FIELD.test(s), "a selector for an input, textarea or select would read what visitors type");
const regex = z
  .string()
  .min(1)
  .max(500)
  .refine((s) => {
    try {
      new RegExp(s);
      return true;
    } catch {
      return false;
    }
  }, "not a valid regular expression");
const urlMatch = z
  .strictObject({
    // One of the business's sites, without www (B329).
    host: z
      .string()
      .regex(/^(?!www\.)[a-z0-9.-]{1,253}$/, "a site's name in lowercase, such as shop.example")
      .optional(),
    path: z
      .strictObject({ op: z.enum(["equals", "prefix", "contains"]), value: z.string().min(1).max(500) })
      .optional(),
    query: z.strictObject({ param: z.string().min(1).max(100), value: z.string().max(500).optional() }).optional(),
    regex: regex.optional(),
  })
  .refine((u) => u.host || u.path || u.query || u.regex, "a site, a path, a query parameter or a pattern to match");
const extractor = z.discriminatedUnion("from", [
  z.strictObject({ from: z.literal("url"), part: z.enum(["href", "path", "host", "hash"]) }),
  z.strictObject({ from: z.literal("query"), param: z.string().min(1).max(100) }),
  z.strictObject({ from: z.literal("text"), selector: selector.optional(), number: z.boolean().optional() }),
  z.strictObject({
    from: z.literal("attribute"),
    name: z
      .string()
      .regex(/^[a-zA-Z_:][\w:.-]{0,99}$/, "an attribute name")
      .refine((n) => n.toLowerCase() !== "value", "the value attribute can hold what a visitor typed"),
    selector: selector.optional(),
    number: z.boolean().optional(),
  }),
  z.strictObject({
    from: z.literal("dataLayer"),
    key: z.string().regex(/^[\w$-]{1,100}(\.[\w$-]{1,100}){0,6}$/, "a dataLayer key, such as ecommerce.value"),
  }),
  z.strictObject({ from: z.literal("constant"), value: scalar }),
]);
const trigger = z.discriminatedUnion("on", [
  z.strictObject({ on: z.literal("page"), url: urlMatch }),
  z.strictObject({ on: z.literal("click"), selector, url: urlMatch.optional() }),
  z.strictObject({
    on: z.literal("submit"),
    selector,
    url: urlMatch.optional(),
    // The one form field a rule may read, on submit, as an identify (B161).
    identify: z
      .strictObject({
        field: z.string().regex(/^[\w\-[\].]{1,100}$/, "the field's name attribute"),
        kind: z.enum(["email", "phone"]),
      })
      .optional(),
  }),
  z.strictObject({ on: z.literal("visible"), selector, url: urlMatch.optional() }),
  z.strictObject({ on: z.literal("dataLayer"), event: z.string().min(1).max(200) }),
]);
const codelessRule = z.strictObject({
  event: z.string().min(1).max(200),
  trigger,
  properties: z.record(z.string().regex(/^[\w$-]{1,100}$/, "letters, digits, _, $ and -"), extractor).default({}),
  enabled: z.boolean().default(true),
});

// D25: an audience rule, a closed shape, so it can be previewed, diffed and approved.
const traitName = z.string().min(1).max(100);
const days = z.int().min(1).max(3650);
export type AudienceRule =
  | { all: AudienceRule[] }
  | { any: AudienceRule[] }
  | { not: AudienceRule }
  | { trait: string; op: "equals"; value: string | number | boolean }
  | { trait: string; op: "in"; value: (string | number | boolean)[] }
  | { trait: string; op: "contains"; value: string }
  | { trait: string; op: "exists" }
  | { trait: string; op: "gt" | "gte" | "lt" | "lte"; value: number }
  | { trait: string; op: "before" | "after"; value: string }
  | { trait: string; op: "withinDays" | "olderThanDays"; days: number }
  | {
      event: string;
      days: number;
      count?: { atLeast: number } | { atMost: number } | undefined;
      valueSum?: { over: number; currency?: string | undefined } | undefined;
      where?: Record<string, string> | undefined;
    }
  | { audience: string };
const isoDate = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "a date, such as 2026-01-31");
export const audienceRule: z.ZodType<AudienceRule> = z.lazy(() =>
  z.union([
    z.strictObject({ all: z.array(audienceRule).min(1).max(20) }),
    z.strictObject({ any: z.array(audienceRule).min(1).max(20) }),
    z.strictObject({ not: audienceRule }),
    z.strictObject({ trait: traitName, op: z.literal("equals"), value: scalar }),
    z.strictObject({ trait: traitName, op: z.literal("in"), value: z.array(scalar).min(1).max(100) }),
    z.strictObject({ trait: traitName, op: z.literal("contains"), value: z.string().min(1).max(500) }),
    z.strictObject({ trait: traitName, op: z.literal("exists") }),
    z.strictObject({ trait: traitName, op: z.enum(["gt", "gte", "lt", "lte"]), value: z.number().finite() }),
    z.strictObject({ trait: traitName, op: z.enum(["before", "after"]), value: isoDate }),
    z.strictObject({ trait: traitName, op: z.enum(["withinDays", "olderThanDays"]), days }),
    z.strictObject({
      event: z.string().min(1).max(200),
      days,
      count: z
        .union([
          z.strictObject({ atLeast: z.int().min(1).max(1_000_000) }),
          z.strictObject({ atMost: z.int().min(0).max(1_000_000) }),
        ])
        .optional(),
      // currency: what over is in, so it means the same when the workspace reports in another (D39).
      valueSum: z
        .strictObject({
          over: z.number().finite(),
          currency: z
            .string()
            .regex(/^[A-Z]{3}$/, "a three letter currency, such as USD")
            .optional(),
        })
        .optional(),
      where: z.record(z.string().regex(/^[\w$-]{1,100}$/), z.string().max(500)).optional(),
    }),
    z.strictObject({ audience: z.string().min(1) }),
  ]),
);
const key = z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/, "lowercase letters, digits, - and _");
const audience = z.strictObject({
  name: z.string().min(1).max(200),
  rule: audienceRule,
  destinations: z.array(z.string().min(1)).max(20).default([]),
});
// B113: traits read from a warehouse. Its first column is an identifier of type match.
const traitQuery = z.strictObject({
  warehouse: z.string().min(1),
  sql: z.string().min(1).max(20_000),
  match: idType,
  every: z.enum(["1h", "6h", "1d"]).default("1d"),
});

export const configSchema = z.strictObject({
  v: z.literal(1),
  plan: z
    .record(z.string().min(1), planEntry)
    .default({})
    .superRefine((plan, ctx) => {
      for (const [key, e] of Object.entries(plan)) {
        if (key === "*" && Object.keys(e).some((k) => k !== "unplanned" && k !== "personal"))
          ctx.addIssue({ code: "custom", path: [key], message: "the * entry takes only unplanned and personal" });
        if (key !== "*" && e.unplanned !== undefined)
          ctx.addIssue({ code: "custom", path: [key, "unplanned"], message: "unplanned belongs on the * entry" });
      }
    }),
  destinations: z
    .record(z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/, "lowercase letters, digits, - and _"), destination)
    .default({}),
  consent: consent.optional(),
  identity: identity.optional(),
  rules: z.record(key, codelessRule).default({}),
  // D25: the properties of an event its rollups count by, for audience rules.
  rollups: z
    .record(
      z.string().min(1).max(200),
      z
        .array(z.string().regex(/^[\w$-]{1,100}$/, "a property name"))
        .min(1)
        .max(3),
    )
    .default({}),
  audiences: z.record(key, audience).default({}),
  traitQueries: z.record(key, traitQuery).default({}),
});

export type Config = z.infer<typeof configSchema>;
export type DestinationConfig = Config["destinations"][string];
export type PlanEntry = Config["plan"][string];

export type CodelessRule = Config["rules"][string];
export type Audience = Config["audiences"][string];
export type TraitQuery = Config["traitQueries"][string];

export const EMPTY_CONFIG: Config = {
  v: 1,
  plan: {},
  destinations: {},
  rules: {},
  rollups: {},
  audiences: {},
  traitQueries: {},
};
