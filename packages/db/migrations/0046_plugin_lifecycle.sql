CREATE TABLE "plugin_versions" (
	"package" text NOT NULL,
	"integrity" text NOT NULL,
	"version" text NOT NULL,
	"modules" jsonb NOT NULL,
	"allowed" jsonb NOT NULL,
	"link" text,
	"body" "bytea" NOT NULL,
	"installed_by" text NOT NULL,
	"installed_at" timestamp with time zone NOT NULL,
	"replaced_at" timestamp with time zone NOT NULL,
	CONSTRAINT "plugin_versions_package_integrity_pk" PRIMARY KEY("package","integrity")
);
--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "allowed" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "link" text;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "newer" jsonb;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "trouble" jsonb;--> statement-breakpoint
ALTER TABLE "plugin_versions" ADD CONSTRAINT "plugin_versions_package_plugins_package_fk" FOREIGN KEY ("package") REFERENCES "public"."plugins"("package") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- What each plugin was allowed until now. A script and personal details keep their own answer.
UPDATE "plugins" SET "allowed" =
  (CASE WHEN "modules"->'modules' @> '[{"kind":"destination"}]' THEN '["send"]'::jsonb ELSE '[]'::jsonb END)
  || (CASE WHEN "modules"->'modules' @> '[{"kind":"source"}]' THEN '["bring"]'::jsonb ELSE '[]'::jsonb END)
  || (CASE WHEN "personal" AND "modules"->'modules' @> '[{"personal":true}]' THEN '["personal"]'::jsonb ELSE '[]'::jsonb END)
  || (CASE WHEN "browser" THEN '["script"]'::jsonb ELSE '[]'::jsonb END);
