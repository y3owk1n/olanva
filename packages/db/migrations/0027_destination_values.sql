CREATE TABLE "destination_values" (
	"workspace_id" uuid NOT NULL,
	"destination" text NOT NULL,
	"key" text NOT NULL,
	"values" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "destination_values_workspace_id_destination_key_pk" PRIMARY KEY("workspace_id","destination","key")
);
--> statement-breakpoint
ALTER TABLE "destination_values" ADD CONSTRAINT "destination_values_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "destination_values" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "destination_values" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "destination_values" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
