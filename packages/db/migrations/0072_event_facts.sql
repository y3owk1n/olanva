-- A row is seen in its own workspace, or by system jobs, as before (0002_rls.sql). The two settings are
-- read once for a query and not for every row, which halves what a report over many rows takes (D74).
-- A new workspace table says SELECT ol_isolate('its_name') in its migration and nothing else.
CREATE FUNCTION ol_isolate(tab regclass, col name DEFAULT 'workspace_id') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tab);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tab);
  EXECUTE format('DROP POLICY IF EXISTS workspace_isolation ON %s', tab);
  EXECUTE format(
    'CREATE POLICY workspace_isolation ON %s USING (%I = (SELECT nullif(current_setting(''ol.workspace_id'', true), '''')::uuid) OR (SELECT coalesce(current_setting(''ol.scope'', true), '''') = ''system'')) WITH CHECK (ol_visible(%I))',
    tab, col, col);
END
$$;
--> statement-breakpoint
SELECT ol_isolate(polrelid::regclass, CASE WHEN polrelid = 'workspaces'::regclass THEN 'id' ELSE 'workspace_id' END)
FROM pg_policy WHERE polname = 'workspace_isolation';
--> statement-breakpoint
-- What a report asks of an event. Each says exactly one thing about a body, so Postgres may keep the answer.
-- A number sent as a number or as text. Anything else is no value.
CREATE FUNCTION ol_number(t text) RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN CASE WHEN t ~ '^-?[0-9]{1,15}([.][0-9]{1,30})?$' THEN t::numeric END;
--> statement-breakpoint
-- When it happened. What an app or a file brings, or a till sends, can come long after, so its own time
-- counts (B264). A site's or a server's counts when it arrives, as a clock out there may be wrong. Postgres
-- knows no year 0 and no place 16 hours from London, and JavaScript does, so such a time is no time.
CREATE FUNCTION ol_happened(body jsonb, received timestamptz) RETURNS timestamptz LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN CASE
    WHEN (body->'context'->'connector' IS NOT NULL OR body->'context'->>'offline' IN ('store', 'phone', 'other'))
      AND body->>'timestamp' ~ '^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,9})?)?(Z|[+-](0[0-9]|1[0-4]):[0-5][0-9])$'
    THEN least((body->>'timestamp')::timestamptz, received)
    ELSE received
  END;
--> statement-breakpoint
CREATE FUNCTION ol_paid(p jsonb) RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN coalesce(ol_number(p->>'value'), ol_number(p->>'revenue'), ol_number(p->>'total'));
--> statement-breakpoint
-- The event's own word for its currency. One no bank knows, such as RM, stays as it is (D39).
CREATE FUNCTION ol_paid_in(p jsonb) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN nullif(upper(left(btrim(p->>'currency'), 10)), '');
--> statement-breakpoint
-- What the goods in an order cost the business, when it says: the whole, or each product's (B348).
CREATE FUNCTION ol_cost(p jsonb) RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN coalesce(ol_number(p->>'cost'), CASE WHEN p->'products'->0 ? 'cost' THEN (
    SELECT CASE WHEN bool_and(ol_number(i->>'cost') IS NOT NULL) THEN sum(ol_number(i->>'cost') * coalesce(ol_number(i->>'quantity'), 1)) END
    FROM jsonb_array_elements(p->'products') i) END);
--> statement-breakpoint
DROP INDEX "events_workspace_id_name_received_at_index";--> statement-breakpoint
-- All at once, as each would write the whole table again.
ALTER TABLE "events"
  ADD COLUMN "happened" timestamp with time zone GENERATED ALWAYS AS (ol_happened(body, received_at)) STORED,
  ADD COLUMN "paid" numeric GENERATED ALWAYS AS (ol_paid(body->'properties')) STORED,
  ADD COLUMN "paid_in" text GENERATED ALWAYS AS (ol_paid_in(body->'properties')) STORED,
  ADD COLUMN "cost" numeric GENERATED ALWAYS AS (ol_cost(body->'properties')) STORED;
--> statement-breakpoint
CREATE INDEX "events_workspace_id_name_received_at_index" ON "events" USING btree ("workspace_id","name","received_at")
  INCLUDE ("id", "event_id", "source_id", "profile_id", "anonymous_id", "ephemeral", "order_id", "happened", "paid", "paid_in", "cost")
  WHERE "events"."name" is not null;
