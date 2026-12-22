DROP INDEX "deliveries_due";--> statement-breakpoint
DROP INDEX "ingest_queue_workspace_id_received_at_index";--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "leased_until" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "deliveries_to_send" ON "deliveries" USING btree ("workspace_id","destination","next_at","id") WHERE "deliveries"."status" in ('pending', 'retrying') and "deliveries"."path" = 'server';--> statement-breakpoint
CREATE INDEX "deliveries_unconfirmed" ON "deliveries" USING btree ("created_at") WHERE "deliveries"."status" = 'pending' and "deliveries"."path" = 'browser';--> statement-breakpoint
CREATE INDEX "events_received_at_index" ON "events" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "ingest_queue_workspace_id_id_index" ON "ingest_queue" USING btree ("workspace_id","id");--> statement-breakpoint
-- These fill and empty all day, so their dead rows go early and often rather than by share of the table.
ALTER TABLE "ingest_queue" SET (autovacuum_vacuum_scale_factor = 0, autovacuum_vacuum_threshold = 5000, autovacuum_analyze_scale_factor = 0, autovacuum_analyze_threshold = 5000);--> statement-breakpoint
ALTER TABLE "raw_outbox" SET (autovacuum_vacuum_scale_factor = 0, autovacuum_vacuum_threshold = 5000);--> statement-breakpoint
ALTER TABLE "ingest_dedup" SET (autovacuum_vacuum_scale_factor = 0.02);--> statement-breakpoint
ALTER TABLE "deliveries" SET (autovacuum_vacuum_scale_factor = 0.02);--> statement-breakpoint
ALTER TABLE "events" SET (autovacuum_vacuum_insert_scale_factor = 0.05);
