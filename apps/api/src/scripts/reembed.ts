import { pathToFileURL } from 'node:url';
import {
  createChunker,
  createModels,
  loadConfig,
  type Embedder,
  type Preset,
} from '@askmydoc/core';
import { closeConnections, reembed, type ReembedDeps } from '@askmydoc/db';

export function reembedDeps(
  preset: Preset,
  embedder: Embedder = createModels(preset).embedder,
): ReembedDeps {
  return { embedder, chunker: createChunker(), provider: preset.name };
}

// Switches the database to MODEL_PROVIDER's embedding model. Run with the API stopped.
async function main(): Promise<void> {
  const { preset } = loadConfig(process.env);
  try {
    const result = await reembed(reembedDeps(preset));
    console.log(
      `Re-embedded ${result.versions} version(s) into ${result.chunks} chunk(s) with ${preset.embedModel} (${preset.embedDim} dims).`,
    );
  } finally {
    await closeConnections();
  }
}

// Runs only as `npm run reembed`, so tests can import reembedDeps without re-embedding.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
