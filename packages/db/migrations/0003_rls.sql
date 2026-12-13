-- Hand-written: row-level security, the database half of privacy. app_user is not
-- the owner and has no BYPASSRLS, so it sees and writes only rows of the user that
-- withUser() put in app.user_id. With no user set, every query returns nothing.
-- nullif: a pooled connection that ran an earlier withUser reads the setting as ''
-- (not null), and ''::uuid would throw instead of returning no rows.
-- Not FORCE: the owner (migrate, repos/auth.ts, repos/system.ts, reembed) needs the
-- cross-user view.
ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "documents_user_isolation" ON "documents"
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "document_versions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "document_versions_user_isolation" ON "document_versions"
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "version_pages" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "version_pages_user_isolation" ON "version_pages"
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "chunks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "chunks_user_isolation" ON "chunks"
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
