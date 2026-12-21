CREATE TABLE "warehouse_files" (
	"workspace_id" uuid NOT NULL,
	"destination" text NOT NULL,
	"key" text NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"rows" integer,
	"report" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone NOT NULL,
	"error" text,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "warehouse_files_workspace_id_destination_key_pk" PRIMARY KEY("workspace_id","destination","key")
);
--> statement-breakpoint
CREATE TABLE "warehouse_state" (
	"workspace_id" uuid NOT NULL,
	"destination" text NOT NULL,
	"since" timestamp with time zone NOT NULL,
	"scanned_through" timestamp with time zone,
	"profiles_at" timestamp with time zone,
	"lease_until" timestamp with time zone,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	CONSTRAINT "warehouse_state_workspace_id_destination_pk" PRIMARY KEY("workspace_id","destination")
);
--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "warehouse_files" ADD CONSTRAINT "warehouse_files_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse_state" ADD CONSTRAINT "warehouse_state_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "warehouse_files_status_next_at_index" ON "warehouse_files" USING btree ("status","next_at");--> statement-breakpoint
CREATE INDEX "profiles_workspace_id_updated_at_index" ON "profiles" USING btree ("workspace_id","updated_at");--> statement-breakpoint
ALTER TABLE "warehouse_state" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "warehouse_state" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "warehouse_state" USING (fw_visible(workspace_id)) WITH CHECK (fw_visible(workspace_id));--> statement-breakpoint
ALTER TABLE "warehouse_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "warehouse_files" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "warehouse_files" USING (fw_visible(workspace_id)) WITH CHECK (fw_visible(workspace_id));
