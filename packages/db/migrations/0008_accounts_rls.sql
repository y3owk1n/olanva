-- Workspace policy for the account tables (B140). Members go with their user.
ALTER TABLE members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE members FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON members USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON api_keys USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE approvals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE approvals FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON approvals USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workspace_isolation ON audit_log USING (ol_visible(workspace_id)) WITH CHECK (ol_visible(workspace_id));
--> statement-breakpoint
ALTER TABLE members ADD CONSTRAINT members_user_fk FOREIGN KEY (user_id) REFERENCES auth."user" (id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE api_keys ADD CONSTRAINT api_keys_user_fk FOREIGN KEY (user_id) REFERENCES auth."user" (id) ON DELETE CASCADE;
