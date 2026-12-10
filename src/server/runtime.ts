import { GeminiAIProvider } from './ai/geminiProvider.js';
import type { AIProvider } from './ai/types.js';
import { createApp, type AppRuntime } from './app.js';
import { loadConfig, type AppConfig } from './config.js';
import { ensureDemoUsers } from './seed.js';
import { FirestoreRepository, GcsMediaStore } from './storage/gcpRepository.js';
import { PostgresRepository } from './storage/postgresRepository.js';
import type { MediaStore, Repository } from './storage/repository.js';
import { LocalMediaStore, SqliteRepository } from './storage/sqliteRepository.js';
import { SupabaseMediaStore } from './storage/supabaseStorage.js';

export interface ServerRuntimeContext extends AppRuntime {
  config: AppConfig;
  repo: Repository;
  media: MediaStore;
  ai: AIProvider | null;
}

const GLOBAL_RUNTIME_KEY = '__reclaimServerRuntimePromise';

export async function createConfiguredRuntime(
  configOverride?: AppConfig,
): Promise<ServerRuntimeContext> {
  const config = configOverride ?? loadConfig();

  if (config.ephemeralSecretsUsed) {
    console.warn(
      '[ReClaim AI] Using ephemeral runtime secrets. Configure SESSION_SECRET and RECOVERY_TOKEN_SECRET for persistent deployments.',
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
  } else if (config.storageMode === 'supabase') {
    if (!config.databaseUrl) {
      throw new Error('DATABASE_URL (or SUPABASE_DB_URL) is required when STORAGE_MODE=supabase.');
    }
    repo = new PostgresRepository({
      connectionString: config.databaseUrl,
      sslMode: config.postgresSsl,
      sslCa: config.postgresCaPem,
      maxConnections: config.postgresPoolMax ?? (config.isVercel ? 5 : 10),
      reuseSharedPool: Boolean(config.isVercel),
    });

    if (config.supabaseUrl && config.supabaseServiceRoleKey) {
      media = new SupabaseMediaStore({
        supabaseUrl: config.supabaseUrl,
        serviceRoleKey: config.supabaseServiceRoleKey,
        bucket: config.supabaseStorageBucket,
      });
    } else if (config.isVercel && config.isProduction) {
      throw new Error(
        'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required on Vercel when STORAGE_MODE=supabase.',
      );
    } else {
      media = new LocalMediaStore(config.localUploadDir);
    }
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
        timeoutMs: config.geminiTimeoutMs,
        maxRetries: config.geminiMaxRetries,
      })
    : null;

  if (!ai) {
    console.warn(
      '[ReClaim AI] GEMINI_API_KEY is not set. Live Gemini AI extraction, embeddings, and agentic matching will return HTTP 503 until configured.',
    );
  }

  const runtime = createApp({ config, repo, media, ai });
  return {
    ...runtime,
    config,
    repo,
    media,
    ai,
  };
}

/**
 * Cold-start single-flight runtime loader reused across warm Vercel Function invocations.
 */
export async function getServerRuntime(): Promise<ServerRuntimeContext> {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_RUNTIME_KEY]) {
    g[GLOBAL_RUNTIME_KEY] = createConfiguredRuntime().catch((err) => {
      delete g[GLOBAL_RUNTIME_KEY];
      throw err;
    });
  }
  return g[GLOBAL_RUNTIME_KEY] as Promise<ServerRuntimeContext>;
}