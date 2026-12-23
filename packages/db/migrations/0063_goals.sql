CREATE TABLE "goals" (
	"workspace_id" uuid NOT NULL,
	"measure" text NOT NULL,
	"amount" double precision NOT NULL,
	"currency" text,
	"tz" text NOT NULL,
	"set_by" text NOT NULL,
	"set_at" timestamp with time zone NOT NULL,
	CONSTRAINT "goals_workspace_id_measure_pk" PRIMARY KEY("workspace_id","measure")
);
--> statement-breakpoint
ALTER TABLE "alert_rules" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "alert_rules" ADD COLUMN "tz" text;--> statement-breakpoint
ALTER TABLE "alert_rules" ADD COLUMN "next_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "alerts" ADD COLUMN "about" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "goals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "goals" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
