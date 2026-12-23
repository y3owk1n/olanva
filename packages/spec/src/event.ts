import { z } from "zod";

// Wire format: Segment's six calls with their common fields (D3).
// Loose, so fields we do not list (originalTimestamp, _metadata) reach the raw log as received.
const json = z.record(z.string(), z.unknown());

const common = {
  messageId: z.string().min(1).max(100).optional(),
  anonymousId: z.string().min(1).max(200).optional(),
  userId: z.string().min(1).max(200).optional(),
  timestamp: z.iso.datetime({ offset: true }).optional(),
  sentAt: z.iso.datetime({ offset: true }).optional(),
  context: z.looseObject({}).optional(),
  integrations: json.optional(),
};

const track = z.looseObject({
  ...common,
  type: z.literal("track"),
  event: z.string().min(1).max(200),
  properties: json.optional(),
});
const identify = z.looseObject({ ...common, type: z.literal("identify"), traits: json.optional() });
const page = z.looseObject({
  ...common,
  type: z.literal("page"),
  name: z.string().max(200).optional(),
  properties: json.optional(),
});
const screen = z.looseObject({
  ...common,
  type: z.literal("screen"),
  name: z.string().max(200).optional(),
  properties: json.optional(),
});
const group = z.looseObject({
  ...common,
  type: z.literal("group"),
  groupId: z.string().min(1).max(200),
  traits: json.optional(),
});
const alias = z.looseObject({ ...common, type: z.literal("alias"), previousId: z.string().min(1).max(200) });

export const eventSchema = z
  .discriminatedUnion("type", [track, identify, page, screen, group, alias])
  .refine((e) => e.anonymousId !== undefined || e.userId !== undefined, {
    message: "anonymousId or userId is required",
  })
  .refine((e) => e.type !== "alias" || e.userId !== undefined, {
    message: "alias needs userId",
    path: ["userId"],
  });

// A source connector's event (D27). A CRM record has no user or anonymous id of the site's, so an
// email, a phone or a typed external id (context.externalIds) stands in for them. A refund often says
// only which order or payment it is for, and its person is that order's (B269).
const traitsOf = (e: { context?: Record<string, unknown> | undefined; traits?: Record<string, unknown> | undefined }) =>
  ({ ...(e.context?.["traits"] as object), ...e.traits }) as Record<string, unknown>;
export const connectorEventSchema = z.discriminatedUnion("type", [track, identify]).refine(
  (e) => {
    const t = traitsOf(e);
    const ext = e.context?.["externalIds"];
    return (
      e.anonymousId !== undefined ||
      e.userId !== undefined ||
      typeof t["email"] === "string" ||
      typeof t["phone"] === "string" ||
      (Array.isArray(ext) && ext.length > 0) ||
      (e.type === "track" && ["order_id", "payment_id"].some((k) => typeof e.properties?.[k] === "string"))
    );
  },
  { message: "an id, an email, a phone, an external id or an order is required" },
);

export type Event = z.infer<typeof eventSchema>;
export type EventType = Event["type"];

export const MAX_BATCH_EVENTS = 1000;

export const batchSchema = z.object({
  batch: z.array(z.unknown()).min(1).max(MAX_BATCH_EVENTS),
  sentAt: z.iso.datetime({ offset: true }).optional(),
  writeKey: z.string().optional(),
  context: z.looseObject({}).optional(),
});

export type Batch = z.infer<typeof batchSchema>;

// Segment's single-event paths (B2).
export const pathTypes = { t: "track", i: "identify", p: "page", s: "screen", g: "group", a: "alias" } as const;

// What `olanva tail` sees of each accepted event (B12). Small enough for a
// Postgres NOTIFY payload, and free of traits and properties.
export type TailSummary = {
  ws: string;
  src: string;
  rcv: string;
  id: string;
  type: EventType;
  event?: string;
  anonymousId?: string;
  userId?: string;
};

export const TAIL_CHANNEL = "ol_tail";
// Held, shared, by whoever watches, so the collector knows someone does.
export const TAIL_LOCK = [7261, 1] as const;
