ALTER TABLE "sources" ADD COLUMN "collect_host" text;--> statement-breakpoint
ALTER TABLE "sources" ADD CONSTRAINT "sources_collectHost_unique" UNIQUE("collect_host");