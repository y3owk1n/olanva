CREATE TABLE "tagger_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"source_id" uuid NOT NULL,
	"origin" text NOT NULL,
	"mode" text NOT NULL,
	"token_hash" text NOT NULL,
	"secret_hash" text,
	"console_url" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tagger_sessions" ADD CONSTRAINT "tagger_sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tagger_sessions" ADD CONSTRAINT "tagger_sessions_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tagger_sessions_token_hash_index" ON "tagger_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "tagger_sessions_secret_hash_index" ON "tagger_sessions" USING btree ("secret_hash");--> statement-breakpoint
ALTER TABLE "tagger_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tagger_sessions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "tagger_sessions" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
