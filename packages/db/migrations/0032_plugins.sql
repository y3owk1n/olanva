CREATE TABLE "plugins" (
	"package" text PRIMARY KEY NOT NULL,
	"version" text NOT NULL,
	"integrity" text NOT NULL,
	"modules" jsonb NOT NULL,
	"browser" boolean DEFAULT false NOT NULL,
	"installed_by" text NOT NULL,
	"installed_at" timestamp with time zone DEFAULT now() NOT NULL
);
