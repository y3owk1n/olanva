CREATE TABLE "replays" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"requested_by" text NOT NULL,
	"destinations" jsonb NOT NULL,
	"mode" text NOT NULL,
	"from" timestamp with time zone,
	"to" timestamp with time zone,
	"force" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"report" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "replays" ADD CONSTRAINT "replays_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "replays_workspace_id_created_at_index" ON "replays" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "replays_queued" ON "replays" USING btree ("id") WHERE "replays"."status" = 'queued';--> statement-breakpoint
ALTER TABLE replays ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE replays FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON replays USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
