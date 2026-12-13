-- Hand-written: the vector size comes from the model preset. migrate.ts replaces
-- {{EMBED_DIM}} before running this; drizzle-kit never generates this column.
CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
ALTER TABLE "chunks" ADD COLUMN "embedding" vector({{EMBED_DIM}});
--> statement-breakpoint
CREATE INDEX "chunks_embedding_idx" ON "chunks" USING hnsw ("embedding" vector_cosine_ops);
