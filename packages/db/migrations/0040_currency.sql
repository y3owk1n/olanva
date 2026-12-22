CREATE TABLE "fx_rates" (
	"currency" text NOT NULL,
	"day" date NOT NULL,
	"per_eur" numeric NOT NULL,
	CONSTRAINT "fx_rates_currency_day_pk" PRIMARY KEY("currency","day")
);
--> statement-breakpoint
CREATE TABLE "workspace_rates" (
	"workspace_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"since" date NOT NULL,
	"worth" numeric NOT NULL,
	"in_currency" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "workspace_rates_workspace_id_currency_since_pk" PRIMARY KEY("workspace_id","currency","since")
);
--> statement-breakpoint
ALTER TABLE "rollups" DROP CONSTRAINT "rollups_workspace_id_profile_id_event_day_dims_pk";--> statement-breakpoint
ALTER TABLE "rollups" ADD COLUMN "currency" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "rollups" ADD CONSTRAINT "rollups_workspace_id_profile_id_event_day_dims_currency_pk" PRIMARY KEY("workspace_id","profile_id","event","day","dims","currency");--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "workspace_rates" ADD CONSTRAINT "workspace_rates_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_rates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspace_rates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY workspace_isolation ON "workspace_rates" USING (fw_visible(workspace_id)) WITH CHECK (fw_visible(workspace_id));--> statement-breakpoint
-- How many of a currency a euro bought, by the last rate published before a day. Banks publish in
-- the afternoon and not at weekends, so the day's own rate would change what was already counted.
-- A rate over a month older is no rate, as banks stop listing some currencies.
CREATE FUNCTION fw_per_eur(cur text, d date) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN cur = 'EUR' THEN 1 ELSE (SELECT per_eur FROM fx_rates WHERE currency = cur AND day < d AND day >= d - 31 ORDER BY day DESC LIMIT 1) END
$$;--> statement-breakpoint
-- What one of a currency was worth in another on a day, by the rate the workspace set itself.
CREATE FUNCTION fw_own_rate(ws uuid, cur text, target text, d date) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT r.worth * CASE WHEN r.in_currency = target THEN 1 ELSE fw_per_eur(target, d) / fw_per_eur(r.in_currency, d) END
  FROM workspace_rates r WHERE r.workspace_id = ws AND r.currency = cur AND r.since <= d ORDER BY r.since DESC LIMIT 1
$$;--> statement-breakpoint
-- An amount in another currency on the day it was paid (D39). The workspace's own rate wins. Null
-- when nobody has a rate, so an amount is never added up as if it were in the target's.
CREATE FUNCTION fw_convert(ws uuid, amount numeric, cur text, target text, d date) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN amount IS NULL OR cur IS NULL OR target IS NULL OR cur = target THEN amount ELSE amount * coalesce(
    fw_own_rate(ws, cur, target, d),
    1 / nullif(fw_own_rate(ws, target, cur, d), 0),
    fw_per_eur(target, d) / fw_per_eur(cur, d)) END
$$;
