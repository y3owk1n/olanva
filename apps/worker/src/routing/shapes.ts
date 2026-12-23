import { asSystem, deliveries, ingestQueue } from "@olanva/db";
import type { DestinationModule } from "@olanva/plugin-kit";
import type { Clock } from "./clock.js";
import type { VersionCache } from "./versions.js";

// What routing passes around.
export type Body = Record<string, any>;

export type Row = typeof ingestQueue.$inferSelect;

export type RouterSource = { id: string; name: string; type: string; country: string | null; currency: string | null };

export type NewDelivery = typeof deliveries.$inferInsert;

// An order id is a string or a number in practice. Anything else is not searchable.
export function orderId(body: Body): string | null {
  const v = body["properties"]?.["order_id"];
  return typeof v === "string" || typeof v === "number" ? String(v) : null;
}

export type RouterDeps = {
  db: Parameters<typeof asSystem>[0];
  versions: VersionCache;
  catalogue: Record<string, DestinationModule<any>>;
  now: Clock;
};
