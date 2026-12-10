import { GeminiAIProvider } from './ai/geminiProvider.js';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { ensureDemoUsers } from './seed.js';
import { FirestoreRepository, GcsMediaStore } from './storage/gcpRepository.js';
import type { MediaStore, Repository } from './storage/repository.js';
import { LocalMediaStore, SqliteRepository } from './storage/sqliteRepository.js';

async function bootstrap(): Promise<void> {
  const config = loadConfig();

  if (config.ephemeralSecretsUsed) {
    console.warn(
      '[ReClaim AI] Using ephemeral runtime secrets. Configure SESSION_SECRET and RECOVERY_TOKEN_SECRET for persistent multi-instance deployments.',
    );
  }

  let repo: Repository;
  let media: MediaStore;

  if (config.storageMode === 'gcp') {
    if (!config.gcsBucketName) {
      throw new Error('GCS_BUCKET_NAME is required when STORAGE_MODE=gcp.');
    }
    repo = new FirestoreRepository(
      config.googleCloudProject,
      config.firestoreCollectionPrefix,
    );
    media = new GcsMediaStore(config.gcsBucketName, config.googleCloudProject);
  } else {
    repo = new SqliteRepository(config.sqlitePath);
    media = new LocalMediaStore(config.localUploadDir);
  }

  await repo.init();
  await ensureDemoUsers(repo, config.enableDemoUsers);

  const ai = config.geminiApiKey
    ? new GeminiAIProvider({
        apiKey: config.geminiApiKey,
        reasoningModel: config.geminiReasoningModel,
        embeddingModel: config.geminiEmbeddingModel,
      })
    : null;

  if (!ai) {
    console.warn(
      '[ReClaim AI] GEMINI_API_KEY is not set. Live Gemini AI extraction, embeddings, and agentic matching will return HTTP 503 until configured.',
    );
  }

  const { app } = createApp({ config, repo, media, ai });

  const server = app.listen(config.port, '0.0.0.0', () => {
    console.log(
      `[ReClaim AI] Listening on port ${config.port} | storage=${config.storageMode} | ai=${ai ? config.geminiReasoningModel : 'unconfigured'}`,
    );
  });

  const shutdown = async () => {
    server.close(async () => {
      await repo.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap().catch((err) => {
  console.error('[ReClaim AI] Fatal startup error:', err);
  process.exit(1);
});
