CREATE TABLE "log_stream" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"url" text NOT NULL,
	"header" text,
	"secret" text,
	"security_id" bigint NOT NULL,
	"audit_id" bigint NOT NULL,
	"last_sent_at" timestamp with time zone,
	"last_error" text,
	"tries" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone NOT NULL,
	"leased_until" timestamp with time zone
);
