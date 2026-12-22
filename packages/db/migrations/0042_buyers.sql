ALTER TABLE "workspaces" ADD COLUMN "buyers" text DEFAULT 'people' NOT NULL;--> statement-breakpoint
-- Those selling through leads had Companies until now, and keep it.
UPDATE "workspaces" SET "buyers" = 'both' WHERE "kind" IN ('leads', 'both');
