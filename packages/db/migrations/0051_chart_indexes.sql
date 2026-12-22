DROP INDEX "events_workspace_id_name_index";--> statement-breakpoint
CREATE INDEX "deliveries_troubled" ON "deliveries" USING btree ("workspace_id","destination","updated_at") WHERE "deliveries"."status" in ('dead', 'failed', 'retrying');--> statement-breakpoint
CREATE INDEX "events_workspace_id_name_received_at_index" ON "events" USING btree ("workspace_id","name","received_at");