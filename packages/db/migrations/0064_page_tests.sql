CREATE TABLE "page_tests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"link_id" uuid NOT NULL,
	"name" text NOT NULL,
	"a" text NOT NULL,
	"b" text NOT NULL,
	"side" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"kept" text,
	"created_by" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "short_links" ADD COLUMN "other" text;--> statement-breakpoint
ALTER TABLE "visits" ADD COLUMN "test" text;--> statement-breakpoint
ALTER TABLE "page_tests" ADD CONSTRAINT "page_tests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_tests" ADD CONSTRAINT "page_tests_link_id_short_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."short_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "page_tests_workspace_id_index" ON "page_tests" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "page_tests_link_id_index" ON "page_tests" USING btree ("link_id");--> statement-breakpoint
ALTER TABLE "page_tests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "page_tests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "page_tests" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
