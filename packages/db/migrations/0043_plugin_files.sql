CREATE TABLE "plugin_files" (
	"package" text PRIMARY KEY NOT NULL,
	"body" "bytea" NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "kind" text DEFAULT 'npm' NOT NULL;--> statement-breakpoint
ALTER TABLE "plugin_files" ADD CONSTRAINT "plugin_files_package_plugins_package_fk" FOREIGN KEY ("package") REFERENCES "public"."plugins"("package") ON DELETE cascade ON UPDATE no action;