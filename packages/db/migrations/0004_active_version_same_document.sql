ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_id_document_id_user_id_key" UNIQUE("id","document_id","user_id");
--> statement-breakpoint
-- Hand-written from here: Drizzle can't express a column list on ON DELETE SET NULL.
-- (active_version_id, user_id) only kept the active version within the user, so a
-- document could point at a version of another of that user's documents. Adding the
-- document's own id to the key ties the active version to the document itself.
ALTER TABLE "documents" DROP CONSTRAINT "documents_active_version_fk";
--> statement-breakpoint
-- SET NULL lists only active_version_id: a plain SET NULL would also null id and user_id.
ALTER TABLE "documents" ADD CONSTRAINT "documents_active_version_fk"
  FOREIGN KEY ("active_version_id", "id", "user_id")
  REFERENCES "public"."document_versions"("id", "document_id", "user_id")
  ON DELETE SET NULL ("active_version_id");
