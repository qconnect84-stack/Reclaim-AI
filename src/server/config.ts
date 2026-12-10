import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface AppConfig {
  port: number;
  nodeEnv: string;
  isProduction: boolean;
  appOrigin: string;
  geminiApiKey: string | null;
  geminiReasoningModel: string;
  geminiEmbeddingModel: string;
  sessionSecret: string;
  recoveryTokenSecret: string;
  ephemeralSecretsUsed: boolean;
  enableDemoUsers: boolean;
  storageMode: 'local' | 'gcp';
  sqlitePath: string;
  localUploadDir: string;
  googleCloudProject: string | null;
  firestoreCollectionPrefix: string;
  gcsBucketName: string | null;
}

function parseEnvFileIntoProcess(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined || process.env[key] === '') {
      process.env[key] = value;
    }
  }
}

export function loadLocalEnvFiles(): void {
  const cwdEnv = path.resolve(process.cwd(), '.env');
  const homeDir = process.env.HOME || process.env.USERPROFILE || '';
  const homeEnv = homeDir ? path.join(homeDir, '.env') : '';
  parseEnvFileIntoProcess(cwdEnv);
  if (homeEnv && homeEnv !== cwdEnv) {
    parseEnvFileIntoProcess(homeEnv);
  }
}

export function loadConfig(): AppConfig {
  loadLocalEnvFiles();

  const nodeEnv = process.env.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';
  const port = Number.parseInt(process.env.PORT || '8080', 10) || 8080;

  let ephemeralSecretsUsed = false;
  let sessionSecret = process.env.SESSION_SECRET?.trim() || '';
  if (sessionSecret.length < 16) {
    sessionSecret = crypto.randomBytes(32).toString('hex');
    ephemeralSecretsUsed = true;
  }

  let recoveryTokenSecret = process.env.RECOVERY_TOKEN_SECRET?.trim() || '';
  if (recoveryTokenSecret.length < 16) {
    recoveryTokenSecret = crypto.randomBytes(32).toString('hex');
    ephemeralSecretsUsed = true;
  }

  const rawStorageMode = (process.env.STORAGE_MODE || 'local').toLowerCase();
  const storageMode: 'local' | 'gcp' = rawStorageMode === 'gcp' ? 'gcp' : 'local';

  const geminiApiKey =
    process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim() || null;

  return {
    port,
    nodeEnv,
    isProduction,
    appOrigin: process.env.APP_ORIGIN || 'http://localhost:5173',
    geminiApiKey,
    geminiReasoningModel: process.env.GEMINI_REASONING_MODEL?.trim() || 'gemini-4-hydrogen',
    geminiEmbeddingModel: process.env.GEMINI_EMBEDDING_MODEL?.trim() || 'gemini-embedding-2',
    sessionSecret,
    recoveryTokenSecret,
    ephemeralSecretsUsed,
    enableDemoUsers: (process.env.ENABLE_DEMO_USERS ?? 'true').toLowerCase() !== 'false',
    storageMode,
    sqlitePath: process.env.SQLITE_PATH || './data/reclaim.db',
    localUploadDir: process.env.LOCAL_UPLOAD_DIR || './uploads',
    googleCloudProject: process.env.GOOGLE_CLOUD_PROJECT?.trim() || null,
    firestoreCollectionPrefix: process.env.FIRESTORE_COLLECTION_PREFIX?.trim() || 'reclaim_',
    gcsBucketName: process.env.GCS_BUCKET_NAME?.trim() || null,
  };
}
