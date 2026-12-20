import { z } from "zod";

// The stored config (prd/architecture.md, Config). Strict, so a typo is an error, not a silent no-op.

const duration = z.string().regex(/^\d+(s|m|h|d)$/, "a duration such as 30s, 10m, 2h or 7d");

const eventRule = z.strictObject({
  path: z.enum(["server", "browser", "both"]).optional(),
  as: z.string().min(1).max(200).optional(),
});

const destination = z.strictObject({
  module: z.string().min(1),
  connection: z.string().min(1).optional(),
  settings: z.record(z.string(), z.unknown()).default({}),
  purposes: z.array(z.string().min(1)).default([]),
  enabled: z.boolean().default(true),
  events: z.record(z.string().min(1), eventRule).optional(),
});

const planEntry = z.strictObject({
  // A conversion event is a protected item under approvals (D23).
  conversion: z.boolean().optional(),
  routeFrom: z.string().min(1).optional(),
  wait: duration.optional(),
  onViolation: z.enum(["flag", "block"]).optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
});

const purpose = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "lowercase letters, digits and _");
const purposeMap = <T extends z.ZodType>(id: T) => z.record(purpose, z.array(id).min(1));

const adapter = z.discriminatedUnion("adapter", [
  z.strictObject({ adapter: z.literal("tcf"), map: purposeMap(z.int().min(1).max(24)) }),
  z.strictObject({ adapter: z.literal("gpp"), map: purposeMap(z.int().min(1).max(24)), optOut: z.array(purpose).default(["marketing"]) }),
  z.strictObject({ adapter: z.literal("gcm"), map: purposeMap(z.enum(["ad_storage", "analytics_storage", "ad_user_data", "ad_personalization", "functionality_storage", "personalization_storage", "security_storage"])) }),
  z.strictObject({ adapter: z.literal("onetrust"), map: purposeMap(z.string().min(1).max(40)) }),
  z.strictObject({ adapter: z.literal("cookiebot"), map: purposeMap(z.enum(["preferences", "statistics", "marketing"])) }),
  z.strictObject({ adapter: z.literal("api") }),
  z.strictObject({ adapter: z.literal("none"), granted: z.array(purpose).default([]) }),
]);

// necessary is always granted, so it is never listed (prd/architecture.md, Config).
const consent = z.strictObject({
  purposes: z.array(purpose.refine((p) => p !== "necessary", "necessary is always granted, so it is not listed")).default(["analytics", "marketing", "personalization"]),
  adapter,
  gpc: z.strictObject({ deny: z.array(purpose) }).default({ deny: ["marketing"] }),
});

const identity = z.strictObject({
  purpose: purpose.default("analytics"),
  clickIds: z.strictObject({ purpose: purpose.default("marketing"), param: z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/).optional() }).default({ purpose: "marketing" }),
});

export const configSchema = z.strictObject({
  v: z.literal(1),
  plan: z.record(z.string().min(1), planEntry).default({}),
  destinations: z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/, "lowercase letters, digits, - and _"), destination).default({}),
  consent: consent.optional(),
  identity: identity.optional(),
});

export type Config = z.infer<typeof configSchema>;
export type DestinationConfig = Config["destinations"][string];
export type PlanEntry = Config["plan"][string];

export const EMPTY_CONFIG: Config = { v: 1, plan: {}, destinations: {} };
