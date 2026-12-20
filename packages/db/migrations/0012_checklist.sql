CREATE TABLE "checklist" (
	"workspace_id" uuid NOT NULL,
	"item" text NOT NULL,
	"satisfied_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	CONSTRAINT "checklist_workspace_id_item_pk" PRIMARY KEY("workspace_id","item")
);
--> statement-breakpoint
CREATE TABLE "install_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"hash" text NOT NULL,
	"platform" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "kind" text DEFAULT 'shop' NOT NULL;--> statement-breakpoint
ALTER TABLE "checklist" ADD CONSTRAINT "checklist_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "install_links" ADD CONSTRAINT "install_links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "install_links_hash_index" ON "install_links" USING btree ("hash");--> statement-breakpoint
ALTER TABLE checklist ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE checklist FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON checklist USING (fw_visible(workspace_id)) WITH CHECK (fw_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE install_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE install_links FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON install_links USING (fw_visible(workspace_id)) WITH CHECK (fw_visible(workspace_id));
