CREATE TABLE "lead_marks" (
	"workspace_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"person" text NOT NULL,
	"status" text NOT NULL,
	"value" double precision,
	"currency" text,
	"by" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"send_at" timestamp with time zone,
	"sent" text,
	CONSTRAINT "lead_marks_workspace_id_event_id_pk" PRIMARY KEY("workspace_id","event_id")
);
--> statement-breakpoint
CREATE TABLE "withdrawn_events" (
	"workspace_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	CONSTRAINT "withdrawn_events_workspace_id_event_id_pk" PRIMARY KEY("workspace_id","event_id")
);
--> statement-breakpoint
ALTER TABLE "lead_marks" ADD CONSTRAINT "lead_marks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawn_events" ADD CONSTRAINT "withdrawn_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lead_marks_send_at_index" ON "lead_marks" USING btree ("send_at");--> statement-breakpoint
CREATE INDEX "lead_marks_workspace_id_person_index" ON "lead_marks" USING btree ("workspace_id","person");--> statement-breakpoint
ALTER TABLE "lead_marks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "lead_marks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "lead_marks" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));--> statement-breakpoint
ALTER TABLE "withdrawn_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "withdrawn_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "withdrawn_events" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
