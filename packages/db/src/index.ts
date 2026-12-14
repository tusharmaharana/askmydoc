// The owner and app connections and setEmbeddingConfig stay internal: only repos, migrate
// and reembed may open them (spec Privacy). Tests get the connections from ./testing.
export { closeConnections, pingDatabase, type Drizzle } from './connection';
export { withUser, type Tx } from './with-user';
export { reembed, type ReembedDeps } from './reembed';
export { NotImplementedError } from './repos/not-implemented';
export * from './repos/auth';
export * from './repos/chunks-write';
export * from './repos/documents';
export { searchChunks, type SearchHit, type SearchResult } from './repos/search';
export {
  findUnfinishedVersions,
  getEmbeddingConfig,
  hasEmbeddingColumn,
  hasEmbeddingConfigTable,
  type EmbeddingConfig,
} from './repos/system';
export * from './repos/versions';
