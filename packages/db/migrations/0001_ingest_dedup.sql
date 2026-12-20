CREATE TABLE "ingest_dedup" (
	"workspace_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ingest_dedup_source_id_event_id_pk" PRIMARY KEY("source_id","event_id")
);
--> statement-breakpoint
ALTER TABLE "ingest_dedup" ADD CONSTRAINT "ingest_dedup_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingest_dedup" ADD CONSTRAINT "ingest_dedup_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ingest_dedup_received_at_index" ON "ingest_dedup" USING btree ("received_at");