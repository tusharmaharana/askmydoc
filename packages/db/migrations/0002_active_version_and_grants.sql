-- Hand-written: Drizzle can't express a column list on ON DELETE SET NULL. A plain
-- SET NULL on this composite key would also null documents.user_id.
ALTER TABLE "documents" ADD CONSTRAINT "documents_active_version_fk"
  FOREIGN KEY ("active_version_id", "user_id")
  REFERENCES "public"."document_versions"("id", "user_id")
  ON DELETE SET NULL ("active_version_id");
--> statement-breakpoint
-- The active version can't be deleted. When the document itself is being deleted,
-- its row is already gone by the time the cascade reaches its versions, so the
-- lookup finds nothing and the cascade proceeds.
CREATE FUNCTION reject_active_version_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM documents
    WHERE id = OLD.document_id AND active_version_id = OLD.id
  ) THEN
    RAISE EXCEPTION 'cannot delete the active version % of document %', OLD.id, OLD.document_id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER document_versions_reject_active_delete
  BEFORE DELETE ON "document_versions"
  FOR EACH ROW EXECUTE FUNCTION reject_active_version_delete();
--> statement-breakpoint
-- embedding_config holds exactly one row.
CREATE UNIQUE INDEX "embedding_config_single_row" ON "embedding_config" ((true));
--> statement-breakpoint
-- app_user reaches user data only; users, sessions and embedding_config stay
-- with the owner connection (repos/auth.ts, repos/system.ts, migrate, reembed).
GRANT SELECT, INSERT, UPDATE, DELETE
  ON "documents", "document_versions", "version_pages", "chunks"
  TO app_user;
