CREATE TABLE "csp_reports" (
	"workspace_id" uuid NOT NULL,
	"destination" text NOT NULL,
	"host" text NOT NULL,
	"directive" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "csp_reports_workspace_id_destination_host_directive_pk" PRIMARY KEY("workspace_id","destination","host","directive")
);
--> statement-breakpoint
ALTER TABLE "csp_reports" ADD CONSTRAINT "csp_reports_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE csp_reports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE csp_reports FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON csp_reports USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
