import { loadConfig } from '@askmydoc/core';
import { closeConnections, ownerDb } from './connection';
import { migrate } from './migrate';
import './test-database-guard';

// Tests never reach a model, so the Ollama URL is a placeholder.
export default async function migrateTestDatabase(): Promise<void> {
  const { preset } = loadConfig({
    MODEL_PROVIDER: 'qwen-local',
    OLLAMA_BASE_URL: 'http://ollama.invalid/v1',
  });
  try {
    await migrate(ownerDb(), preset);
  } finally {
    await closeConnections();
  }
}
