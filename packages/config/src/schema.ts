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

export const configSchema = z.strictObject({
  v: z.literal(1),
  plan: z.record(z.string().min(1), planEntry).default({}),
  destinations: z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/, "lowercase letters, digits, - and _"), destination).default({}),
  consent: z.record(z.string(), z.unknown()).optional(),
  identity: z.record(z.string(), z.unknown()).optional(),
});

export type Config = z.infer<typeof configSchema>;
export type DestinationConfig = Config["destinations"][string];
export type PlanEntry = Config["plan"][string];

export const EMPTY_CONFIG: Config = { v: 1, plan: {}, destinations: {} };
