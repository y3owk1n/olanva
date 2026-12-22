CREATE TABLE "source_records" (
	"workspace_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"record" text NOT NULL,
	"consent" jsonb NOT NULL,
	CONSTRAINT "source_records_source_id_record_pk" PRIMARY KEY("source_id","record")
);
--> statement-breakpoint
ALTER TABLE "source_state" ADD COLUMN "last_run_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "source_state" ADD COLUMN "running_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "source_records" ADD CONSTRAINT "source_records_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_records" ADD CONSTRAINT "source_records_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "source_records" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "source_records" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
