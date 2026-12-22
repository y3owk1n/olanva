CREATE TABLE "directory_people" (
	"user_id" text PRIMARY KEY NOT NULL,
	"groups" text[] NOT NULL,
	"until" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "group_directory" (
	"group_id" uuid NOT NULL,
	"name" text NOT NULL,
	"role" text NOT NULL,
	"approver" boolean DEFAULT false NOT NULL,
	CONSTRAINT "group_directory_group_id_name_pk" PRIMARY KEY("group_id","name")
);
--> statement-breakpoint
ALTER TABLE "group_directory" ADD CONSTRAINT "group_directory_group_id_workspace_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."workspace_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
DELETE FROM "group_members" WHERE "user_id" NOT IN (SELECT "id" FROM "auth"."user");--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_user_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "directory_people" ADD CONSTRAINT "directory_people_user_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
-- B310: a group's people are those added to it, and those the company's directory puts there. Someone
-- who is both is as they were added, and one the directory puts there twice has the most it gives.
-- Not materialized, so asking about one person reads one person's rows.
CREATE OR REPLACE VIEW "access" WITH (security_invoker = true) AS
WITH own AS NOT MATERIALIZED (SELECT * FROM members WHERE until IS NULL OR until > now()),
added AS NOT MATERIALIZED (SELECT * FROM group_members WHERE until IS NULL OR until > now()),
directed AS NOT MATERIALIZED (
  SELECT DISTINCT ON (r.group_id, p.user_id) r.group_id, p.user_id, r.role, r.approver, p.until
  FROM directory_people p JOIN group_directory r ON r.name = ANY (p.groups) WHERE p.until > now()
  ORDER BY r.group_id, p.user_id, array_position(ARRAY['owner', 'marketer', 'privacy', 'viewer', 'reports'], r.role), r.approver DESC
),
people AS NOT MATERIALIZED (
  SELECT group_id, user_id, role, approver, until, false AS by_directory FROM added
  UNION ALL
  SELECT group_id, user_id, role, approver, until, true FROM directed d WHERE NOT EXISTS (SELECT 1 FROM added a WHERE a.group_id = d.group_id AND a.user_id = d.user_id)
),
through AS NOT MATERIALIZED (
  SELECT w.id AS workspace_id, g.user_id, g.role, g.approver, g.until, g.group_id, g.by_directory FROM people g JOIN workspaces w ON w.group_id = g.group_id
)
SELECT o.workspace_id, o.user_id, o.role, o.approver, o.until, NULL::uuid AS group_id, false AS by_directory FROM own o
  WHERE NOT EXISTS (SELECT 1 FROM through t WHERE t.workspace_id = o.workspace_id AND t.user_id = o.user_id AND t.role = 'owner')
UNION ALL
SELECT t.workspace_id, t.user_id, t.role, t.approver, t.until, t.group_id, t.by_directory FROM through t
  WHERE t.role = 'owner' OR NOT EXISTS (SELECT 1 FROM own o WHERE o.workspace_id = t.workspace_id AND o.user_id = t.user_id);
