import { z } from "zod";

// What a sealed plugin may say, checked before anything here uses it (D42). A key it adds that
// isn't named here is dropped.

const word = z.string().max(200);
const words = z.array(word).max(100);
// Told in full or shortened, never refused for its length.
const cut = (n: number) => z.string().transform((s) => s.slice(0, n));
const span = z
  .number()
  .positive()
  .max(10 * 365 * 86_400_000);
const plainObject = z.record(z.string().max(500), z.unknown());
// A field by its path, never an object's own machinery.
const path = z
  .string()
  .max(300)
  .refine((p) => p.split(".").every((k) => k && !["__proto__", "constructor", "prototype"].includes(k)));
const fields = z.record(
  z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,59}$/),
  z.object({ json: plainObject, optional: z.boolean(), fallback: z.boolean() }),
);
const common = {
  name: z.string().max(63),
  title: z.string().min(1).max(100),
  secrets: words,
  secretDays: z.number().int().positive().max(3650).optional(),
  guide: z.array(z.string().max(1000)).max(20).optional(),
};
const has = <const T extends string>(...names: T[]) =>
  z.array(z.string()).transform((l) => names.filter((n) => l.includes(n)));

export const destinationShape = z.object({
  plain: z.object({
    ...common,
    category: z.enum(["ads", "analytics", "messaging", "warehouse", "other"]),
    defaultPath: z.enum(["server", "browser"]),
    purposes: words.optional(),
    hashed: z
      .array(
        z.object({
          path,
          kind: z.enum([
            "email",
            "email_google",
            "email_google_dm",
            "email_bare",
            "phone",
            "phone_digits",
            "name",
            "name_plain",
            "name_bare",
            "city",
            "state",
            "zip",
            "country",
            "id",
          ]),
        }),
      )
      .max(100)
      .optional(),
    match: z
      .object({
        clickIds: words,
        cookies: words,
        profile: z.object({ clickWindowMs: span.optional(), ids: words }).optional(),
      })
      .optional(),
    names: words.optional(),
    testMode: z.enum(["test_event_code", "validation_endpoint", "validate_only", "marked"]).optional(),
    // JSON has no word for no limit.
    maxEventAgeMs: z
      .number()
      .positive()
      .nullable()
      .transform((v) => v ?? Infinity),
    crmMaxEventAgeMs: span.optional(),
    offlineMaxEventAgeMs: z.record(word, span).optional(),
    sentLabel: word.optional(),
    purchase: z.object({ event: word, names: z.record(word, word) }).optional(),
    onlyNamed: z.literal(true).optional(),
    browser: z.literal(true).optional(),
    everyPage: z.literal(true).optional(),
    pairs: words.optional(),
  }),
  has: has("filter", "skip", "map", "validate", "csp", "erase", "erasureStatus", "check").refine(
    (l) => l.includes("map") && l.includes("validate"),
    "it has no map or no validate",
  ),
  fields,
  refined: z.boolean(),
  errors: z.array(z.object({ field: word.optional(), fix: z.string().max(1000) })).max(200),
  server: z
    .object({
      plain: z.object({
        batchSize: z.number().int().min(1).max(10_000),
        lanes: z.number().int().min(1).max(16).optional(),
      }),
      has: has("send").refine((l) => l.length === 1, "its server part has no send"),
    })
    .optional(),
  audience: z
    .object({
      plain: z.object({
        mode: z.enum(["delta", "replace"]),
        batchSize: z.number().int().min(1).max(1_000_000),
        keys: z
          .array(
            z.object({
              type: z.enum(["email", "phone", "user_id"]),
              kind: z.enum(["email", "email_google", "email_google_dm", "email_bare", "phone", "phone_digits", "id"]),
            }),
          )
          .max(10),
        plain: z.literal(true).optional(),
      }),
      has: has("traits", "create", "add", "remove", "replace", "status"),
    })
    .optional(),
  app: z
    .object({ has: has("account", "write", "only").refine((l) => l.length === 3, "its app part lacks a function") })
    .optional(),
  warehouse: z.boolean(),
});

export const sourceShape = z
  .object({
    plain: z.object({
      ...common,
      kind: z.enum(["webhook", "pull", "costs", "page"]),
      about: z.string().max(200).optional(),
      ownIds: words.optional(),
      codes: z.literal(true).optional(),
      asksConsent: z.literal(true).optional(),
      tryIt: z.string().max(500).optional(),
      ownCode: z.string().max(4000).optional(),
      crm: z.literal(true).optional(),
      platform: z
        .string()
        .regex(/^[a-z][a-z0-9_-]{0,40}$/)
        .optional(),
    }),
    has: has("verify", "greet", "hook", "pull", "campaignOf", "costs", "adCosts"),
    fields,
    refined: z.boolean(),
  })
  .refine(
    (s) =>
      s.plain.kind === "webhook"
        ? s.has.includes("verify") && s.has.includes("hook")
        : s.plain.kind === "page" || s.has.includes(s.plain.kind),
    "a function its kind needs is missing",
  )
  .refine((s) => s.plain.kind !== "costs" || !!s.plain.platform, "it doesn't say whose ads it reads");

const message = cut(2_000);
const result = z.union([
  z.object({ ok: z.literal(true), response: z.unknown().optional(), skipped: cut(200).optional() }),
  z.object({
    ok: z.literal(false),
    retryable: z.boolean().catch(true),
    signIn: z.boolean().optional().catch(undefined),
    retryAfter: z.date().optional().catch(undefined),
    error: z.object({
      message,
      field: word.optional().catch(undefined),
      status: z.number().optional().catch(undefined),
      body: z.unknown().optional(),
    }),
  }),
]);
const erasure = z.object({
  status: z.enum(["requested", "confirmed", "failed"]),
  ref: z.string().max(1000).optional(),
  message: message.optional(),
});
const event = z.looseObject({
  type: z.enum(["track", "identify"]),
  dedupKey: z.string().max(1000),
  event: z.string().max(500).optional(),
  shared: z.boolean().optional(),
  record: z.string().max(500).optional(),
  code: word.optional(),
  ad: z.object({ platform: word, id: word.optional(), campaign: word.optional() }).optional(),
  consent: z
    .array(z.object({ purpose: word, granted: z.boolean(), at: word, since: word.optional() }))
    .max(50)
    .optional(),
  traits: plainObject.optional(),
  properties: plainObject.optional(),
  context: plainObject.optional(),
});
const reason = cut(300);
const whole = z.number().min(0).max(1e12).transform(Math.round);
const events = z.array(event).max(10_000);

// What each function may answer. One not named here may answer any plain data.
export const ANSWERS: Record<string, z.ZodType> = {
  skip: cut(200).optional(),
  filter: z.boolean(),
  validate: z.array(z.object({ field: word, message })).max(1000),
  csp: z.partialRecord(
    z.enum(["script-src", "connect-src", "img-src", "frame-src"]),
    z
      .array(
        z
          .string()
          .regex(/^((https|wss):\/\/)?[a-z0-9.*-]+(:\d+)?(\/[^\s;,'"]*)?$/i)
          .max(500),
      )
      .max(50),
  ),
  erase: erasure,
  erasureStatus: erasure,
  check: z.object({ ok: z.boolean(), message, field: word.optional() }),
  // Each on its own, so one that can't be read says nothing of the rest.
  "server.send": z
    .array(result.catch({ ok: false, retryable: true, error: { message: "its answer for this event can't be read" } }))
    .max(10_000),
  "audience.traits": words,
  "audience.create": z.string().max(1000),
  "audience.replace": z.string().max(1000),
  "audience.add": z
    .object({
      refused: z.array(z.number().int().min(0)).max(100_000).optional(),
      skipped: z.number().int().min(0).optional(),
    })
    .optional(),
  "audience.remove": z.unknown().transform(() => undefined),
  "audience.status": z.object({
    status: word,
    size: word.optional(),
    matchRate: word.optional(),
    detail: z.unknown().optional(),
  }),
  "app.account": z.string().max(1000),
  "app.write": z.object({ key: z.string().max(1000), values: plainObject }),
  // Only nothing says a request is the vendor's.
  verify: reason.optional(),
  greet: z.string().max(1000).optional(),
  campaignOf: z.object({ id: z.string().max(500), name: z.string().max(1000) }).optional(),
  hook: z.union([z.object({ events }), z.object({ ignored: reason }), z.object({ rejected: reason })]),
  pull: z.object({
    done: z.boolean().optional(),
    value: z
      .object({
        events,
        rejected: z.array(z.object({ reason, sample: cut(20_000) })).max(10_000),
        cursor: z.unknown(),
        account: z.string().max(1000).optional(),
      })
      .optional(),
  }),
  costs: z
    .array(
      z.object({
        day: z.iso.date(),
        campaignId: z.string().max(500),
        campaign: z.string().max(1000),
        channel: z.enum(["Paid search", "Paid social", "Display ads"]),
        spend: z.number(),
        currency: z.string().regex(/^[A-Z]{3}$/),
        clicks: whole.optional(),
        impressions: whole.optional(),
        whole: z.literal(true).optional(),
      }),
    )
    .max(200_000),
  adCosts: z
    .array(
      z.object({
        day: z.iso.date(),
        campaignId: z.string().max(500),
        groupId: z.string().max(500),
        group: z.string().max(1000),
        adId: z.string().max(500),
        ad: z.string().max(1000),
        spend: z.number(),
        currency: z.string().regex(/^[A-Z]{3}$/),
        clicks: whole.optional(),
        impressions: whole.optional(),
      }),
    )
    .max(200_000),
};
