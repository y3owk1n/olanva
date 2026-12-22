CREATE TABLE "violations" (
	"workspace_id" uuid NOT NULL,
	"event" text NOT NULL,
	"rule" text NOT NULL,
	"day" date NOT NULL,
	"action" text NOT NULL,
	"message" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"sample" jsonb NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "violations_workspace_id_event_rule_day_pk" PRIMARY KEY("workspace_id","event","rule","day")
);
--> statement-breakpoint
ALTER TABLE "violations" ADD CONSTRAINT "violations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE violations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE violations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON violations USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
