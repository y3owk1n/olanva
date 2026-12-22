ALTER TABLE "source_days" ADD COLUMN "bots" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "source_days" ADD COLUMN "own" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "ignore" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "visits" ADD COLUMN "content" text;--> statement-breakpoint
ALTER TABLE "visits" ADD COLUMN "term" text;--> statement-breakpoint
ALTER TABLE "visits" ADD COLUMN "page" text;--> statement-breakpoint
ALTER TABLE "visits" ADD COLUMN "exit" text;--> statement-breakpoint
ALTER TABLE "visits" ADD COLUMN "pages" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "visits" ADD COLUMN "device" text;--> statement-breakpoint
ALTER TABLE "visits" ADD COLUMN "country" text;--> statement-breakpoint
-- Visits from before know none of this. Setup works them all out again from the events, as it does
-- when there are none (packages/insights/src/visits.ts).
TRUNCATE "visits";
