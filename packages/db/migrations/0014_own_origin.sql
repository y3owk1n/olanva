ALTER TABLE "events" ADD COLUMN "own_origin" boolean;--> statement-breakpoint
ALTER TABLE "ingest_queue" ADD COLUMN "own_origin" boolean;--> statement-breakpoint
CREATE INDEX "events_order_id" ON "events" USING btree ("workspace_id",("body"->'properties'->>'order_id'));