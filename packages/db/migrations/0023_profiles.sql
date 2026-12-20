CREATE TABLE "identifiers" (
	"workspace_id" uuid NOT NULL,
	"type" text NOT NULL,
	"value" text NOT NULL,
	"profile_id" uuid NOT NULL,
	"first_seen" timestamp with time zone NOT NULL,
	"last_seen" timestamp with time zone NOT NULL,
	CONSTRAINT "identifiers_workspace_id_type_value_pk" PRIMARY KEY("workspace_id","type","value")
);
--> statement-breakpoint
CREATE TABLE "profile_click_ids" (
	"workspace_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"type" text NOT NULL,
	"value" text NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	CONSTRAINT "profile_click_ids_workspace_id_profile_id_type_pk" PRIMARY KEY("workspace_id","profile_id","type")
);
--> statement-breakpoint
CREATE TABLE "profile_consent" (
	"workspace_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"granted" boolean NOT NULL,
	"source" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "profile_consent_workspace_id_profile_id_purpose_pk" PRIMARY KEY("workspace_id","profile_id","purpose")
);
--> statement-breakpoint
CREATE TABLE "profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"seq" bigserial NOT NULL,
	"merged_into" uuid
);
--> statement-breakpoint
CREATE TABLE "refused_links" (
	"workspace_id" uuid NOT NULL,
	"a_type" text NOT NULL,
	"a_value" text NOT NULL,
	"b_type" text NOT NULL,
	"b_value" text NOT NULL,
	"reason" text NOT NULL,
	"first_event_id" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "refused_links_workspace_id_a_type_a_value_b_type_b_value_pk" PRIMARY KEY("workspace_id","a_type","a_value","b_type","b_value")
);
--> statement-breakpoint
CREATE TABLE "rollups" (
	"workspace_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"event" text NOT NULL,
	"day" date NOT NULL,
	"dims" text DEFAULT '' NOT NULL,
	"count" integer NOT NULL,
	"value_sum" double precision DEFAULT 0 NOT NULL,
	CONSTRAINT "rollups_workspace_id_profile_id_event_day_dims_pk" PRIMARY KEY("workspace_id","profile_id","event","day","dims")
);
--> statement-breakpoint
CREATE TABLE "traits" (
	"workspace_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"name" text NOT NULL,
	"value" jsonb NOT NULL,
	"source" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "traits_workspace_id_profile_id_name_pk" PRIMARY KEY("workspace_id","profile_id","name")
);
--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "profile_id" uuid;--> statement-breakpoint
ALTER TABLE "identifiers" ADD CONSTRAINT "identifiers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_click_ids" ADD CONSTRAINT "profile_click_ids_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_consent" ADD CONSTRAINT "profile_consent_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refused_links" ADD CONSTRAINT "refused_links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rollups" ADD CONSTRAINT "rollups_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "traits" ADD CONSTRAINT "traits_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "identifiers_workspace_id_profile_id_index" ON "identifiers" USING btree ("workspace_id","profile_id");--> statement-breakpoint
CREATE INDEX "profiles_workspace_id_merged_into_index" ON "profiles" USING btree ("workspace_id","merged_into");--> statement-breakpoint
CREATE INDEX "rollups_workspace_id_event_day_index" ON "rollups" USING btree ("workspace_id","event","day");--> statement-breakpoint
CREATE INDEX "events_workspace_id_profile_id_index" ON "events" USING btree ("workspace_id","profile_id");--> statement-breakpoint
ALTER TABLE "profiles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "profiles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "profiles" USING (fw_visible(workspace_id)) WITH CHECK (fw_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE "identifiers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "identifiers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "identifiers" USING (fw_visible(workspace_id)) WITH CHECK (fw_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE "refused_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "refused_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "refused_links" USING (fw_visible(workspace_id)) WITH CHECK (fw_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE "traits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "traits" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "traits" USING (fw_visible(workspace_id)) WITH CHECK (fw_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE "profile_consent" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "profile_consent" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "profile_consent" USING (fw_visible(workspace_id)) WITH CHECK (fw_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE "profile_click_ids" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "profile_click_ids" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "profile_click_ids" USING (fw_visible(workspace_id)) WITH CHECK (fw_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE "rollups" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rollups" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "rollups" USING (fw_visible(workspace_id)) WITH CHECK (fw_visible(workspace_id));
