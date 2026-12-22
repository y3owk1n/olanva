CREATE TABLE "kept_apart" (
	"workspace_id" uuid NOT NULL,
	"a" uuid NOT NULL,
	"b" uuid NOT NULL,
	"by" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "kept_apart_workspace_id_a_b_pk" PRIMARY KEY("workspace_id","a","b")
);
--> statement-breakpoint
ALTER TABLE "identifiers" ADD COLUMN "event_id" text;--> statement-breakpoint
ALTER TABLE "kept_apart" ADD CONSTRAINT "kept_apart_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kept_apart" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "kept_apart" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "kept_apart" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
