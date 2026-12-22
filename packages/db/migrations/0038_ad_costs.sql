CREATE TABLE "ad_costs" (
	"workspace_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"day" date NOT NULL,
	"campaign_id" text NOT NULL,
	"campaign" text NOT NULL,
	"platform" text NOT NULL,
	"channel" text NOT NULL,
	"spend" double precision NOT NULL,
	"currency" text NOT NULL,
	"clicks" bigint DEFAULT 0 NOT NULL,
	"impressions" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "ad_costs_source_id_day_campaign_id_pk" PRIMARY KEY("source_id","day","campaign_id")
);
--> statement-breakpoint
ALTER TABLE "ad_costs" ADD CONSTRAINT "ad_costs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_costs" ADD CONSTRAINT "ad_costs_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_costs_workspace_id_day_index" ON "ad_costs" USING btree ("workspace_id","day");--> statement-breakpoint
ALTER TABLE "ad_costs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ad_costs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "ad_costs" USING (fw_visible(workspace_id)) WITH CHECK (fw_visible(workspace_id));