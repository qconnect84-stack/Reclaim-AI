import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readGoogleOAuthConfig, type GoogleOAuthConfig } from './auth/google.js';
import { readSupabaseOAuthConfig, type SupabaseOAuthConfig } from './auth/supabaseOAuth.js';

export interface AppConfig {
  port: number;
  nodeEnv: string;
  isProduction: boolean;
  isVercel?: boolean;
  appOrigin: string;
  googleOAuth?: GoogleOAuthConfig | null;
  supabaseOAuth?: SupabaseOAuthConfig | null;
  allowedOrigins?: string[];
  geminiApiKey: string | null;
  geminiReasoningModel: string;
  geminiEmbeddingModel: string;
  geminiTimeoutMs?: number;
  geminiMaxRetries?: number;
  sessionSecret: string;
  recoveryTokenSecret: string;
  ephemeralSecretsUsed: boolean;
  enableDemoUsers: boolean;
  storageMode: 'local' | 'supabase' | 'gcp';
  sqlitePath: string;
  localUploadDir: string;
  databaseUrl?: string | null;
  supabaseUrl?: string | null;
  supabaseServiceRoleKey?: string | null;
  supabaseStorageBucket?: string;
  postgresCaPem?: string | null;
  postgresSsl?: 'auto' | 'true' | 'false';
  postgresPoolMax?: number;
  googleCloudProject: string | null;
  firestoreCollectionPrefix: string;
  gcsBucketName: string | null;
}

const PLACEHOLDER_PATTERNS = [
  /replace-with/i,
  /changeme/i,
  /placeholder/i,
  /your[-_ ]?secret/i,
  /[•*]{4,}/,
  /^([a-z0-9])\1{15,}$/i,
];

function validateOptionalSupabaseSecretKey(value: string | null): string | null {
  if (!value) return null;
  if (/[•*]{3,}/.test(value)) {
    throw new Error(
      'SUPABASE_SECRET_KEY / SUPABASE_SERVICE_ROLE_KEY appears masked (contains bullet/asterisk characters). Copy the full unmasked key from Supabase Dashboard -> Settings -> API Keys.',
    );
  }
  return value;
}

const MODEL_NAME_PATTERN = /^[a-zA-Z0-9._:/-]{3,80}$/;

function validateModelName(raw: string | undefined, fallback: string, label: string): string {
  const value = (raw ?? '').trim() || fallback;
  if (!MODEL_NAME_PATTERN.test(value)) {
    throw new Error(`Invalid ${label} configuration: "${value}".`);
  }
  return value;
}

function clampInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = Number.parseInt((raw ?? '').trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function collectAllowedOrigins(env: NodeJS.ProcessEnv, appOrigin: string): string[] {
  const candidates = [
    appOrigin,
    ...(env.CORS_ALLOWED_ORIGINS?.split(',') ?? []),
    env.VERCEL_URL ? `https://${env.VERCEL_URL.replace(/^https?:\/\//, '')}` : '',
    env.VERCEL_BRANCH_URL ? `https://${env.VERCEL_BRANCH_URL.replace(/^https?:\/\//, '')}` : '',
    env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL.replace(/^https?:\/\//, '')}`
      : '',
  ];

  const normalized = new Set<string>();
  for (const item of candidates) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    try {
      const url = new URL(trimmed);
      normalized.add(url.origin);
    } catch {
      // ignore invalid origin strings
    }
  }
  return Array.from(normalized);
}

export function isWeakOrPlaceholderSecret(value: string, minLength = 32): boolean {
  const trimmed = value.trim();
  if (trimmed.length < minLength) return true;
  return PLACEHOLDER_PATTERNS.some((re) => re.test(trimmed));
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (env === process.env) {
    loadLocalEnvFiles();
  }

  const isVercel = env.VERCEL === '1' || env.VERCEL === 'true' || Boolean(env.VERCEL_ENV);
  const nodeEnv =
    env.NODE_ENV || (env.VERCEL_ENV === 'production' || env.VERCEL_ENV === 'preview' ? 'production' : 'development');
  const isProduction = nodeEnv === 'production';
  const port = Number.parseInt(env.PORT || '8080', 10) || 8080;

  let ephemeralSecretsUsed = false;
  let sessionSecret = env.SESSION_SECRET?.trim() || '';
  let recoveryTokenSecret = env.RECOVERY_TOKEN_SECRET?.trim() || '';

  if (isProduction) {
    if (isWeakOrPlaceholderSecret(sessionSecret, 32)) {
      throw new Error(
        'Production startup blocked: SESSION_SECRET must be at least 32 characters and not a placeholder value.',
      );
    }
    if (isWeakOrPlaceholderSecret(recoveryTokenSecret, 32)) {
      throw new Error(
        'Production startup blocked: RECOVERY_TOKEN_SECRET must be at least 32 characters and not a placeholder value.',
      );
    }
    if (sessionSecret === recoveryTokenSecret) {
      throw new Error(
        'Production startup blocked: SESSION_SECRET and RECOVERY_TOKEN_SECRET must be distinct.',
      );
    }
  } else {
    if (isWeakOrPlaceholderSecret(sessionSecret, 16)) {
      sessionSecret = crypto.randomBytes(32).toString('hex');
      ephemeralSecretsUsed = true;
    }
    if (isWeakOrPlaceholderSecret(recoveryTokenSecret, 16)) {
      recoveryTokenSecret = crypto.randomBytes(32).toString('hex');
      ephemeralSecretsUsed = true;
    }
  }

  const rawStorageMode = (env.STORAGE_MODE || 'local').toLowerCase();
  const storageMode: 'local' | 'supabase' | 'gcp' =
    rawStorageMode === 'gcp'
      ? 'gcp'
      : rawStorageMode === 'supabase' || rawStorageMode === 'postgres'
        ? 'supabase'
        : 'local';

  const databaseUrl =
    env.DATABASE_URL?.trim() || env.SUPABASE_DB_URL?.trim() || null;
  const supabaseUrl = env.SUPABASE_URL?.trim() || null;
  const supabaseServiceRoleKey = validateOptionalSupabaseSecretKey(
    env.SUPABASE_SECRET_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim() || null,
  );
  const supabaseStorageBucket =
    env.SUPABASE_STORAGE_BUCKET?.trim() || 'reclaim-evidence';
  const rawPgSsl = (env.POSTGRES_SSL || 'auto').toLowerCase();
  const postgresSsl: 'auto' | 'true' | 'false' =
    rawPgSsl === 'true' ? 'true' : rawPgSsl === 'false' ? 'false' : 'auto';
  const postgresPoolMax = clampInt(
    env.POSTGRES_POOL_MAX,
    isVercel ? 5 : 10,
    1,
    20,
  );

  if (isVercel && isProduction && storageMode === 'local') {
    throw new Error(
      'Vercel production deployment requires STORAGE_MODE=supabase (SQLite and local disk are ephemeral in serverless functions).',
    );
  }
  if (storageMode === 'supabase' && isVercel && isProduction) {
    if (!databaseUrl) {
      throw new Error('DATABASE_URL is required in Vercel production when STORAGE_MODE=supabase.');
    }
    if (!supabaseUrl || !supabaseServiceRoleKey) {
      throw new Error(
        'SUPABASE_URL and SUPABASE_SECRET_KEY (or legacy SUPABASE_SERVICE_ROLE_KEY) are required in Vercel production for private Supabase Storage.',
      );
    }
  }

  const geminiApiKey =
    env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim() || null;
  const geminiReasoningModel = validateModelName(
    env.GEMINI_REASONING_MODEL,
    'gemini-4-hydrogen',
    'GEMINI_REASONING_MODEL',
  );
  const geminiEmbeddingModel = validateModelName(
    env.GEMINI_EMBEDDING_MODEL,
    'gemini-embedding-2',
    'GEMINI_EMBEDDING_MODEL',
  );
  const geminiTimeoutMs = clampInt(env.GEMINI_TIMEOUT_MS, 45_000, 5_000, 120_000);
  const geminiMaxRetries = clampInt(env.GEMINI_MAX_RETRIES, 2, 0, 4);

  const appOrigin =
    env.APP_ORIGIN?.trim() ||
    (env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL.replace(/^https?:\/\//, '')}`
      : env.VERCEL_URL
        ? `https://${env.VERCEL_URL.replace(/^https?:\/\//, '')}`
        : 'http://localhost:5173');
  const allowedOrigins = collectAllowedOrigins(env, appOrigin);

  // R02: Never enable passwordless demo accounts in production by default
  const enableDemoUsers = isProduction
    ? env.ENABLE_DEMO_USERS === 'true' &&
      env.ALLOW_DEMO_USERS_IN_PRODUCTION === 'true'
    : (env.ENABLE_DEMO_USERS ?? 'true').toLowerCase() !== 'false';

  return {
    port,
    nodeEnv,
    isProduction,
    isVercel,
    appOrigin,
    googleOAuth: readGoogleOAuthConfig(env, appOrigin, isProduction),
    supabaseOAuth: readSupabaseOAuthConfig(env, appOrigin, isProduction),
    allowedOrigins,
    geminiApiKey,
    geminiReasoningModel,
    geminiEmbeddingModel,
    geminiTimeoutMs,
    geminiMaxRetries,
    sessionSecret,
    recoveryTokenSecret,
    ephemeralSecretsUsed,
    enableDemoUsers,
    storageMode,
    sqlitePath: env.SQLITE_PATH || './data/reclaim.db',
    localUploadDir: env.LOCAL_UPLOAD_DIR || './uploads',
    databaseUrl,
    supabaseUrl,
    supabaseServiceRoleKey,
    supabaseStorageBucket,
    postgresCaPem: env.POSTGRES_CA_PEM?.replace(/\\n/g, '\n') || null,
    postgresSsl,
    postgresPoolMax,
    googleCloudProject: env.GOOGLE_CLOUD_PROJECT?.trim() || null,
    firestoreCollectionPrefix: env.FIRESTORE_COLLECTION_PREFIX?.trim() || 'reclaim_',
    gcsBucketName: env.GCS_BUCKET_NAME?.trim() || null,
  };
}
