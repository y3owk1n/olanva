CREATE TABLE "group_members" (
	"group_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"approver" boolean DEFAULT false NOT NULL,
	"until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_members_group_id_user_id_pk" PRIMARY KEY("group_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "workspace_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "group_id" uuid;--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_group_id_workspace_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."workspace_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_members_user_id_index" ON "group_members" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_group_id_workspace_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."workspace_groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspaces_group_id_index" ON "workspaces" USING btree ("group_id");--> statement-breakpoint
-- D49: who may be in which workspace now, and as what. A role given there wins over the group's, save
-- that a group's owner is an owner in all of it. One that has ended isn't here, so nothing that reads
-- this has to ask. security_invoker keeps members' and workspaces' row policies in force.
CREATE VIEW "access" WITH (security_invoker = true) AS
WITH own AS (SELECT * FROM members WHERE until IS NULL OR until > now()),
through AS (
  SELECT w.id AS workspace_id, g.user_id, g.role, g.approver, g.until, g.group_id FROM group_members g JOIN workspaces w ON w.group_id = g.group_id WHERE g.until IS NULL OR g.until > now()
)
SELECT o.workspace_id, o.user_id, o.role, o.approver, o.until, NULL::uuid AS group_id FROM own o
  WHERE NOT EXISTS (SELECT 1 FROM through t WHERE t.workspace_id = o.workspace_id AND t.user_id = o.user_id AND t.role = 'owner')
UNION ALL
SELECT t.workspace_id, t.user_id, t.role, t.approver, t.until, t.group_id FROM through t
  WHERE t.role = 'owner' OR NOT EXISTS (SELECT 1 FROM own o WHERE o.workspace_id = t.workspace_id AND o.user_id = t.user_id);
