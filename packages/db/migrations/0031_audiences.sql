CREATE TABLE "audience_members" (
	"workspace_id" uuid NOT NULL,
	"audience" text NOT NULL,
	"profile_id" uuid NOT NULL,
	"joined_at" timestamp with time zone NOT NULL,
	"left_at" timestamp with time zone,
	CONSTRAINT "audience_members_workspace_id_audience_profile_id_pk" PRIMARY KEY("workspace_id","audience","profile_id")
);
--> statement-breakpoint
CREATE TABLE "audience_sent" (
	"workspace_id" uuid NOT NULL,
	"audience" text NOT NULL,
	"destination" text NOT NULL,
	"profile_id" uuid NOT NULL,
	"keys" jsonb NOT NULL,
	CONSTRAINT "audience_sent_workspace_id_audience_destination_profile_id_pk" PRIMARY KEY("workspace_id","audience","destination","profile_id")
);
--> statement-breakpoint
CREATE TABLE "audience_state" (
	"workspace_id" uuid NOT NULL,
	"audience" text NOT NULL,
	"evaluated_at" timestamp with time zone,
	"size" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp with time zone,
	"last_error" text,
	CONSTRAINT "audience_state_workspace_id_audience_pk" PRIMARY KEY("workspace_id","audience")
);
--> statement-breakpoint
CREATE TABLE "audience_syncs" (
	"workspace_id" uuid NOT NULL,
	"audience" text NOT NULL,
	"destination" text NOT NULL,
	"list_id" text,
	"last_sync_at" timestamp with time zone,
	"reconciled_at" timestamp with time zone,
	"vendor_status" jsonb,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"lease_until" timestamp with time zone,
	CONSTRAINT "audience_syncs_workspace_id_audience_destination_pk" PRIMARY KEY("workspace_id","audience","destination")
);
--> statement-breakpoint
CREATE TABLE "trait_query_state" (
	"workspace_id" uuid NOT NULL,
	"query" text NOT NULL,
	"last_run_at" timestamp with time zone,
	"rows" integer,
	"matched" integer,
	"last_error" text,
	"lease_until" timestamp with time zone,
	CONSTRAINT "trait_query_state_workspace_id_query_pk" PRIMARY KEY("workspace_id","query")
);
--> statement-breakpoint
ALTER TABLE "audience_members" ADD CONSTRAINT "audience_members_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audience_sent" ADD CONSTRAINT "audience_sent_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audience_state" ADD CONSTRAINT "audience_state_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audience_syncs" ADD CONSTRAINT "audience_syncs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trait_query_state" ADD CONSTRAINT "trait_query_state_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audience_members_workspace_id_profile_id_index" ON "audience_members" USING btree ("workspace_id","profile_id");--> statement-breakpoint
ALTER TABLE "audience_state" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audience_state" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "audience_state" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));--> statement-breakpoint
ALTER TABLE "audience_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audience_members" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "audience_members" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));--> statement-breakpoint
ALTER TABLE "audience_syncs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audience_syncs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "audience_syncs" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));--> statement-breakpoint
ALTER TABLE "audience_sent" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audience_sent" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "audience_sent" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));--> statement-breakpoint
ALTER TABLE "trait_query_state" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "trait_query_state" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "trait_query_state" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
--> statement-breakpoint
CREATE FUNCTION ol_try_timestamptz(v text) RETURNS timestamptz LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  RETURN v::timestamptz;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;
