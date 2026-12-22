CREATE TABLE "summaries" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"emails" text[] DEFAULT '{}'::text[] NOT NULL,
	"webhook" text,
	"webhook_hint" text,
	"chat" text,
	"day" integer NOT NULL,
	"hour" integer NOT NULL,
	"tz" text NOT NULL,
	"next_at" timestamp with time zone NOT NULL,
	"asked" boolean DEFAULT false NOT NULL,
	"last_sent_at" timestamp with time zone,
	"last_result" jsonb
);
--> statement-breakpoint
ALTER TABLE "alert_rules" ADD COLUMN "chat" text;--> statement-breakpoint
ALTER TABLE "summaries" ADD CONSTRAINT "summaries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "summaries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "summaries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "summaries" USING (fw_visible(workspace_id)) WITH CHECK (fw_visible(workspace_id));