DROP INDEX "events_order_id";--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "order_id" text;--> statement-breakpoint
-- Backfill across workspaces, past the row-level policy (migrations run in one transaction).
SELECT set_config('fw.scope', 'system', true);--> statement-breakpoint
UPDATE "events" SET "order_id" = "body"->'properties'->>'order_id'
  WHERE jsonb_typeof("body"->'properties'->'order_id') IN ('string', 'number');--> statement-breakpoint
CREATE INDEX "events_workspace_id_order_id_index" ON "events" USING btree ("workspace_id","order_id");