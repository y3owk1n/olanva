-- Row-level security backs the app's own workspace filtering (D22, B140).
-- Apps connect, then SET ROLE olanva_app, which owns nothing and so cannot
-- bypass a policy. Every new table with workspace_id needs the same policy.
DO $$
BEGIN
  -- Roles are per cluster, and two databases may migrate at once.
  BEGIN
    CREATE ROLE olanva_app NOLOGIN;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN
    NULL;
  END;
  EXECUTE format('GRANT olanva_app TO %I', current_user);
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO olanva_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO olanva_app;
--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO olanva_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO olanva_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO olanva_app;
--> statement-breakpoint
-- A row is visible in its own workspace, or to system jobs (raw log flush, pruning).
CREATE FUNCTION ol_visible(ws uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('ol.scope', true), '') = 'system'
      OR ws = nullif(current_setting('ol.workspace_id', true), '')::uuid
$$;
--> statement-breakpoint
ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE workspaces FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON workspaces USING (ol_visible(id)) WITH CHECK (ol_visible(id));
--> statement-breakpoint
ALTER TABLE sources ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE sources FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON sources USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE ingest_queue ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ingest_queue FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON ingest_queue USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE raw_outbox ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE raw_outbox FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON raw_outbox USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE ingest_dedup ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ingest_dedup FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON ingest_dedup USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
