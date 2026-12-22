ALTER TABLE "plugins" ALTER COLUMN "kind" SET DEFAULT 'file';--> statement-breakpoint
ALTER TABLE "plugins" DROP COLUMN "lock";
--> statement-breakpoint
-- One added by its name on npm has no file here. It stops, and says to add it again.
UPDATE "plugins" SET "kind" = 'file' WHERE "kind" = 'npm';
