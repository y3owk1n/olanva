-- Same workspace policy as 0002 for the routing tables (B140).
ALTER TABLE drafts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE drafts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON drafts USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE config_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE config_versions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON config_versions USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON events USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE deliveries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE deliveries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON deliveries USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE destination_state ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE destination_state FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON destination_state USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE connections FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON connections USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
