import { createModels, FakeChunker, loadConfig } from '@askmydoc/core';
import { closeConnections, ownerDb, reembed } from '@askmydoc/db';

// Switches the database to MODEL_PROVIDER's embedding model. Run with the API stopped.
async function main(): Promise<void> {
  const { preset } = loadConfig(process.env);
  const { embedder } = createModels(preset);
  try {
    const result = await reembed({
      ownerDb: ownerDb(),
      embedder,
      // FakeChunker (one chunk per page) is the only Chunker until track B ships the
      // table-aware one; the upload pipeline must use the same chunker as this script.
      chunker: new FakeChunker(),
      provider: preset.name,
    });
    console.log(
      `Re-embedded ${result.versions} version(s) into ${result.chunks} chunk(s) with ${preset.embedModel} (${preset.embedDim} dims).`,
    );
  } finally {
    await closeConnections();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
