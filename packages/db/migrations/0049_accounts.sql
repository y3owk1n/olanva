CREATE TABLE "instance_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "security_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"actor" text,
	"action" text NOT NULL,
	"target" text,
	"ip" text,
	"detail" jsonb
);
--> statement-breakpoint
CREATE TABLE "sign_in_tries" (
	"key" text PRIMARY KEY NOT NULL,
	"count" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "security_log_at_index" ON "security_log" USING btree ("at");--> statement-breakpoint
CREATE INDEX "sign_in_tries_started_at_index" ON "sign_in_tries" USING btree ("started_at");--> statement-breakpoint
-- Better Auth's two factor tables, from packages/auth/scripts/schema-sql.ts.
ALTER TABLE "auth"."user" ADD COLUMN "twoFactorEnabled" boolean;--> statement-breakpoint
CREATE TABLE "auth"."twoFactor" ("id" text NOT NULL PRIMARY KEY, "secret" text NOT NULL, "backupCodes" text NOT NULL, "userId" text NOT NULL REFERENCES "auth"."user" ("id") ON DELETE CASCADE, "verified" boolean, "failedVerificationCount" integer, "lockedUntil" timestamptz);--> statement-breakpoint
CREATE INDEX "twoFactor_secret_idx" ON "auth"."twoFactor" ("secret");--> statement-breakpoint
CREATE INDEX "twoFactor_userId_idx" ON "auth"."twoFactor" ("userId");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "auth"."twoFactor" TO olanva_app;--> statement-breakpoint
-- An admin made every account, and vouched for its email.
UPDATE "auth"."user" SET "emailVerified" = true;
