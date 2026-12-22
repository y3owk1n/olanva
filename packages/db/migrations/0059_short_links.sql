CREATE TABLE "short_link_days" (
	"workspace_id" uuid NOT NULL,
	"link_id" uuid NOT NULL,
	"day" date NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "short_link_days_link_id_day_pk" PRIMARY KEY("link_id","day")
);
--> statement-breakpoint
CREATE TABLE "short_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"code" text NOT NULL,
	"base" text NOT NULL,
	"name" text NOT NULL,
	"to" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "short_link_days" ADD CONSTRAINT "short_link_days_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "short_link_days" ADD CONSTRAINT "short_link_days_link_id_short_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."short_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "short_link_days_workspace_id_index" ON "short_link_days" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "short_links_code_index" ON "short_links" USING btree ("code");--> statement-breakpoint
CREATE INDEX "short_links_workspace_id_index" ON "short_links" USING btree ("workspace_id");--> statement-breakpoint
ALTER TABLE "short_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "short_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "short_links" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));--> statement-breakpoint
ALTER TABLE "short_link_days" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "short_link_days" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "short_link_days" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
