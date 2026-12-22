ALTER TABLE "visits" ADD COLUMN "site" text;--> statement-breakpoint
ALTER TABLE "visits" ADD COLUMN "exit_site" text;--> statement-breakpoint
-- Visits from before don't know their site. Setup works them all out again from the events, as it
-- does when there are none (packages/insights/src/visits.ts).
TRUNCATE "visits";
