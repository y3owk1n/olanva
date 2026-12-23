CREATE TABLE "ad_splits" (
	"workspace_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"day" date NOT NULL,
	"platform" text NOT NULL,
	"campaign_id" text NOT NULL,
	"group_id" text NOT NULL,
	"group" text NOT NULL,
	"ad_id" text NOT NULL,
	"ad" text NOT NULL,
	"spend" double precision NOT NULL,
	"currency" text NOT NULL,
	"clicks" bigint DEFAULT 0 NOT NULL,
	"impressions" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "ad_splits_source_id_day_group_id_ad_id_pk" PRIMARY KEY("source_id","day","group_id","ad_id")
);
--> statement-breakpoint
ALTER TABLE "ad_splits" ADD CONSTRAINT "ad_splits_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_splits" ADD CONSTRAINT "ad_splits_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_splits_workspace_id_platform_campaign_id_day_index" ON "ad_splits" USING btree ("workspace_id","platform","campaign_id","day");--> statement-breakpoint
CREATE INDEX "ad_splits_workspace_id_ad_id_index" ON "ad_splits" USING btree ("workspace_id","ad_id");--> statement-breakpoint
ALTER TABLE "ad_splits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ad_splits" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "ad_splits" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
