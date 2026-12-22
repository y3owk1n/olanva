CREATE TABLE "visits" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"person" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"until" timestamp with time zone NOT NULL,
	"source" text,
	"medium" text,
	"campaign" text,
	"click" text,
	"host" text,
	"landed" boolean NOT NULL,
	"said" boolean NOT NULL,
	"held" text
);
--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "visits_workspace_id_person_until_index" ON "visits" USING btree ("workspace_id","person","until");--> statement-breakpoint
CREATE INDEX "visits_workspace_id_until_index" ON "visits" USING btree ("workspace_id","until");--> statement-breakpoint
CREATE INDEX "visits_until_index" ON "visits" USING btree ("until");--> statement-breakpoint
ALTER TABLE "visits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "visits" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "visits" USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
