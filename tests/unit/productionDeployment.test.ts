import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import handler from '../../api/index.js';
import {
  GeminiAIProvider,
  GeminiRateLimitError,
  GeminiUnavailableError,
} from '../../src/server/ai/geminiProvider.js';
import { createApp } from '../../src/server/app.js';
import { loadConfig } from '../../src/server/config.js';
import { ensureDemoUsers } from '../../src/server/seed.js';
import { redactSensitiveText, sanitizeErrorForLog } from '../../src/server/security/redact.js';
import { SqliteRepository } from '../../src/server/storage/sqliteRepository.js';
import { SupabaseMediaStore } from '../../src/server/storage/supabaseStorage.js';

describe('Production Deployment, Security & Serverless Readiness', () => {
  it('enforces Vercel production storage, Supabase Storage credentials, and Gemini model validation', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        VERCEL: '1',
        STORAGE_MODE: 'local',
        SESSION_SECRET: 'prod-session-secret-a1b2c3d4e5f6g7h8i9j0k1',
        RECOVERY_TOKEN_SECRET: 'prod-recovery-secret-z9y8x7w6v5u4t3s2r1q0',
      } as NodeJS.ProcessEnv),
    ).toThrow(/STORAGE_MODE=supabase/i);

    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        VERCEL: '1',
        STORAGE_MODE: 'supabase',
        DATABASE_URL: 'postgresql://user:pass@aws-0-ap-south-1.pooler.supabase.com:6543/postgres',
        SESSION_SECRET: 'prod-session-secret-a1b2c3d4e5f6g7h8i9j0k1',
        RECOVERY_TOKEN_SECRET: 'prod-recovery-secret-z9y8x7w6v5u4t3s2r1q0',
      } as NodeJS.ProcessEnv),
    ).toThrow(/SUPABASE_URL/i);

    expect(() =>
      loadConfig({
        NODE_ENV: 'development',
        GEMINI_REASONING_MODEL: 'bad model name with spaces!',
      } as NodeJS.ProcessEnv),
    ).toThrow(/GEMINI_REASONING_MODEL/i);

    const validVercelCfg = loadConfig({
      NODE_ENV: 'production',
      VERCEL: '1',
      VERCEL_URL: 'reclaim-ai-preview.vercel.app',
      STORAGE_MODE: 'supabase',
      DATABASE_URL: 'postgresql://user:pass@aws-0-ap-south-1.pooler.supabase.com:6543/postgres',
      SUPABASE_URL: 'https://demo-ref.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'service-role-key-example-value',
      SESSION_SECRET: 'prod-session-secret-a1b2c3d4e5f6g7h8i9j0k1',
      RECOVERY_TOKEN_SECRET: 'prod-recovery-secret-z9y8x7w6v5u4t3s2r1q0',
    } as NodeJS.ProcessEnv);

    expect(validVercelCfg.isVercel).toBe(true);
    expect(validVercelCfg.postgresPoolMax).toBe(5);
    expect(validVercelCfg.allowedOrigins).toContain('https://reclaim-ai-preview.vercel.app');
    expect(validVercelCfg.enableDemoUsers).toBe(false);

    // Supports new Supabase sb_secret_... key name & rejects masked UI preview strings
    const sbSecretCfg = loadConfig({
      NODE_ENV: 'production',
      VERCEL: '1',
      STORAGE_MODE: 'supabase',
      DATABASE_URL: 'postgresql://user:pass@aws-0-ap-south-1.pooler.supabase.com:6543/postgres',
      SUPABASE_URL: 'https://demo-ref.supabase.co',
      SUPABASE_SECRET_KEY: 'sb_secret_unmaskedExampleValue12345',
      SESSION_SECRET: 'prod-session-secret-a1b2c3d4e5f6g7h8i9j0k1',
      RECOVERY_TOKEN_SECRET: 'prod-recovery-secret-z9y8x7w6v5u4t3s2r1q0',
    } as NodeJS.ProcessEnv);
    expect(sbSecretCfg.supabaseServiceRoleKey).toBe('sb_secret_unmaskedExampleValue12345');

    // Placeholder OAuth values must leave googleOAuth disabled
    const placeholderOAuth = loadConfig({
      NODE_ENV: 'development',
      APP_ORIGIN: 'http://localhost:5173',
      GOOGLE_OAUTH_CLIENT_ID: 'your_client_id',
      GOOGLE_OAUTH_CLIENT_SECRET: 'your_client_secret',
    } as NodeJS.ProcessEnv);
    expect(placeholderOAuth.googleOAuth).toBeNull();

    const activeOAuth = loadConfig({
      NODE_ENV: 'development',
      APP_ORIGIN: 'http://localhost:5173',
      GOOGLE_OAUTH_CLIENT_ID: '692603371673-example.apps.googleusercontent.com',
      GOOGLE_OAUTH_CLIENT_SECRET: 'GOCSPX-exampleSecretValue123',
    } as NodeJS.ProcessEnv);
    expect(activeOAuth.googleOAuth?.redirectUri).toBe(
      'http://localhost:5173/api/auth/google/callback',
    );

    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        VERCEL: '1',
        STORAGE_MODE: 'supabase',
        DATABASE_URL: 'postgresql://user:pass@aws-0-ap-south-1.pooler.supabase.com:6543/postgres',
        SUPABASE_URL: 'https://demo-ref.supabase.co',
        SUPABASE_SECRET_KEY: 'sb_secret_bPi9P••••••••••••••••••••',
        SESSION_SECRET: 'prod-session-secret-a1b2c3d4e5f6g7h8i9j0k1',
        RECOVERY_TOKEN_SECRET: 'prod-recovery-secret-z9y8x7w6v5u4t3s2r1q0',
      } as NodeJS.ProcessEnv),
    ).toThrow(/masked/i);
  });

  it('redacts API keys, Postgres URLs, JWTs, and runtime secrets from logs', () => {
    const raw =
      'Failed connecting to postgresql://postgres:supersecret@db.host:6543/postgres with key AIzaSyFAKEEXAMPLEKEY123456789012345, oauth GOCSPX-fakeOAuthSecretExample12345 and Bearer eyJhbGciOiJIUzI1NiJ9.payload12345.sig1234567';
    const clean = redactSensitiveText(raw, ['my-custom-session-secret-value-123']);
    expect(clean).not.toContain('supersecret');
    expect(clean).not.toContain('AIzaSy');
    expect(clean).not.toContain('GOCSPX-');
    expect(clean).not.toContain('eyJhbGci');

    const logLine = sanitizeErrorForLog(
      new Error('Error with my-custom-session-secret-value-123 and AIzaSyFAKEEXAMPLEKEY123456789012345'),
      true,
      ['my-custom-session-secret-value-123'],
    );
    expect(logLine).not.toContain('my-custom-session-secret-value-123');
    expect(logLine).not.toContain('AIzaSy');
  });

  it('manages private Supabase Storage buckets, owner-scoped signed upload tickets, and object lifecycle', async () => {
    const bucketState = { created: false };
    const objects = new Map<string, { body: Buffer; contentType: string }>();

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();

      if (url.endsWith('/storage/v1/bucket/reclaim-evidence') && method === 'GET') {
        return new Response(JSON.stringify({ error: 'not found' }), {
          status: bucketState.created ? 200 : 404,
        });
      }
      if (url.endsWith('/storage/v1/bucket') && method === 'POST') {
        bucketState.created = true;
        return new Response(JSON.stringify({ name: 'reclaim-evidence' }), { status: 200 });
      }
      if (url.includes('/storage/v1/object/upload/sign/reclaim-evidence/') && method === 'POST') {
        return new Response(
          JSON.stringify({ url: '/storage/v1/object/upload/sign/reclaim-evidence/staged/test.png?token=abc' }),
          { status: 200 },
        );
      }
      const prefix = '/storage/v1/object/reclaim-evidence/';
      const idx = url.indexOf(prefix);
      if (idx >= 0) {
        const key = decodeURIComponent(url.slice(idx + prefix.length));
        if (method === 'POST') {
          const buf = Buffer.from(init?.body as Uint8Array);
          const headers = (init?.headers ?? {}) as Record<string, string>;
          objects.set(key, {
            body: buf,
            contentType: headers['Content-Type'] || 'image/png',
          });
          return new Response(JSON.stringify({ Key: key }), { status: 200 });
        }
        if (method === 'GET') {
          const item = objects.get(key);
          if (!item) return new Response('Not Found', { status: 404 });
          return new Response(new Uint8Array(item.body), {
            status: 200,
            headers: { 'content-type': item.contentType },
          });
        }
        if (method === 'DELETE') {
          objects.delete(key);
          return new Response(JSON.stringify({ message: 'Deleted' }), { status: 200 });
        }
      }
      return new Response('Unhandled', { status: 500 });
    };

    const store = new SupabaseMediaStore({
      supabaseUrl: 'https://demo.supabase.co',
      serviceRoleKey: 'service-role-key',
      bucket: 'reclaim-evidence',
      fetchImpl: mockFetch,
    });

    const ticket = await store.createSignedUploadTicket('user_123', 'image/png');
    expect(bucketState.created).toBe(true);
    expect(ticket.objectPath.startsWith('staged/user_123/')).toBe(true);
    expect(ticket.signedUrl).toContain('https://demo.supabase.co/storage/v1');

    expect(() => store.resolveOwnedStagedPath('user_123', 'staged/other_user/abc.png')).toThrow(
      /ownership/i,
    );
    expect(() => store.resolveOwnedStagedPath('user_123', 'staged/user_123/../secret.png')).toThrow(
      /invalid/i,
    );

    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    await store.saveImage('sample-1.png', pngBytes, 'image/png');
    const fetched = await store.readImage('sample-1.png');
    expect(fetched?.mimeType).toBe('image/png');
    expect(fetched?.buffer.equals(pngBytes)).toBe(true);

    await store.deleteImage('sample-1.png');
    expect(await store.readImage('sample-1.png')).toBeNull();
  });

  it('retries transient Gemini failures and surfaces typed 429 rate-limit / 503 timeout errors', async () => {
    const provider = new GeminiAIProvider({
      apiKey: 'fake-key-for-unit-test',
      timeoutMs: 80,
      maxRetries: 1,
    });

    const clientAny = (
      provider as unknown as {
        client: {
          models: { embedContent: () => Promise<{ embeddings: Array<{ values: number[] }> }> };
          interactions: { create: () => Promise<unknown> };
        };
      }
    ).client;

    let calls = 0;
    clientAny.models.embedContent = async () => {
      calls += 1;
      if (calls === 1) {
        const err = new Error('503 Service Unavailable') as Error & { status?: number };
        err.status = 503;
        throw err;
      }
      return { embeddings: [{ values: [0.1, 0.2, 0.3] }] };
    };
    const recoveredVec = await provider.embedItem({ textSummary: 'test' });
    expect(recoveredVec).toEqual([0.1, 0.2, 0.3]);
    expect(calls).toBe(2);

    clientAny.models.embedContent = async () => {
      const err = new Error('429 RESOURCE_EXHAUSTED quota exceeded') as Error & { status?: number };
      err.status = 429;
      throw err;
    };
    await expect(provider.embedItem({ textSummary: 'quota test' })).rejects.toBeInstanceOf(
      GeminiRateLimitError,
    );

    clientAny.models.embedContent = () =>
      new Promise((resolve) => setTimeout(() => resolve({ embeddings: [{ values: [1] }] }), 500));
    await expect(provider.embedItem({ textSummary: 'timeout test' })).rejects.toBeInstanceOf(
      GeminiUnavailableError,
    );
  });

  it('routes rewritten Vercel serverless requests cleanly through api/index.ts', async () => {
    const prevSqlite = process.env.SQLITE_PATH;
    const prevStorage = process.env.STORAGE_MODE;
    process.env.STORAGE_MODE = 'local';
    process.env.SQLITE_PATH = ':memory:';
    delete (globalThis as Record<string, unknown>).__reclaimServerRuntimePromise;

    try {
      const req = new EventEmitter() as IncomingMessage & {
        url: string;
        method: string;
        headers: Record<string, string>;
      };
      req.url = '/api/index?__reclaim_path=health';
      req.method = 'GET';
      req.headers = { host: '127.0.0.1' };

      const chunks: Buffer[] = [];
      const headers = new Map<string, string>();
      const res = new EventEmitter() as ServerResponse & {
        statusCode: number;
        headersSent: boolean;
      };
      res.statusCode = 200;
      res.headersSent = false;
      res.setHeader = ((k: string, v: string | number | readonly string[]) => {
        headers.set(k.toLowerCase(), Array.isArray(v) ? v.join(',') : String(v));
        return res;
      }) as ServerResponse['setHeader'];
      res.getHeader = ((k: string) => headers.get(k.toLowerCase())) as ServerResponse['getHeader'];
      res.hasHeader = ((k: string) => headers.has(k.toLowerCase())) as ServerResponse['hasHeader'];
      res.removeHeader = ((k: string) => {
        headers.delete(k.toLowerCase());
      }) as ServerResponse['removeHeader'];
      res.writeHead = ((code: number) => {
        res.statusCode = code;
        res.headersSent = true;
        return res;
      }) as ServerResponse['writeHead'];
      res.write = ((chunk: unknown) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        return true;
      }) as ServerResponse['write'];
      res.end = ((chunk?: unknown) => {
        if (chunk) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
        res.headersSent = true;
        res.emit('finish');
        return res;
      }) as ServerResponse['end'];

      await handler(req, res);
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        ok: boolean;
        service: string;
      };
      expect(body.ok).toBe(true);
      expect(body.service).toBe('reclaim-ai');
    } finally {
      delete (globalThis as Record<string, unknown>).__reclaimServerRuntimePromise;
      if (prevSqlite !== undefined) process.env.SQLITE_PATH = prevSqlite;
      else delete process.env.SQLITE_PATH;
      if (prevStorage !== undefined) process.env.STORAGE_MODE = prevStorage;
      else delete process.env.STORAGE_MODE;
    }
  });

  it('issues authorized Supabase signed upload tickets, validates ownership & magic bytes, and cleans up staged objects', async () => {
    const repo = new SqliteRepository(':memory:');
    await repo.init();
    await ensureDemoUsers(repo, true);

    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    const objects = new Map<string, { body: Buffer; contentType: string }>();
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/storage/v1/bucket')) {
        return new Response(JSON.stringify({ name: 'reclaim-evidence' }), { status: 200 });
      }
      if (url.includes('/storage/v1/object/upload/sign/reclaim-evidence/')) {
        const marker = '/storage/v1/object/upload/sign/reclaim-evidence/';
        const relPath = decodeURIComponent(url.slice(url.indexOf(marker) + marker.length));
        return new Response(
          JSON.stringify({ url: `/storage/v1/object/upload/sign/reclaim-evidence/${relPath}?token=tok` }),
          { status: 200 },
        );
      }
      const prefix = '/storage/v1/object/reclaim-evidence/';
      const idx = url.indexOf(prefix);
      if (idx >= 0) {
        const key = decodeURIComponent(url.slice(idx + prefix.length));
        if (method === 'POST') {
          const buf = Buffer.from(init?.body as Uint8Array);
          const headers = (init?.headers ?? {}) as Record<string, string>;
          objects.set(key, { body: buf, contentType: headers['Content-Type'] || 'image/png' });
          return new Response(JSON.stringify({ Key: key }), { status: 200 });
        }
        if (method === 'GET') {
          const found = objects.get(key);
          if (!found) return new Response('Not Found', { status: 404 });
          return new Response(new Uint8Array(found.body), {
            status: 200,
            headers: { 'content-type': found.contentType },
          });
        }
        if (method === 'DELETE') {
          objects.delete(key);
          return new Response(JSON.stringify({ message: 'deleted' }), { status: 200 });
        }
      }
      return new Response('Not found', { status: 404 });
    };

    const media = new SupabaseMediaStore({
      supabaseUrl: 'https://demo.supabase.co',
      serviceRoleKey: 'service-role-key',
      bucket: 'reclaim-evidence',
      fetchImpl: mockFetch,
    });

    const { app } = createApp({
      config: {
        port: 0,
        nodeEnv: 'test',
        isProduction: false,
        appOrigin: 'http://localhost:5173',
        geminiApiKey: 'test-key',
        geminiReasoningModel: 'gemini-4-hydrogen',
        geminiEmbeddingModel: 'gemini-embedding-2',
        sessionSecret: 'test-session-secret-32-chars-minimum!',
        recoveryTokenSecret: 'test-recovery-secret-32-chars-minimum!',
        ephemeralSecretsUsed: false,
        enableDemoUsers: true,
        storageMode: 'supabase',
        supabaseUrl: 'https://demo.supabase.co',
        sqlitePath: ':memory:',
        localUploadDir: './uploads',
        googleCloudProject: null,
        firestoreCollectionPrefix: 'reclaim_',
        gcsBucketName: null,
      },
      repo,
      media,
      ai: {
        isLive: false,
        modelName: 'double',
        embeddingModelName: 'double-emb',
        extractCharacteristics: async (i) => ({
          normalizedTitle: i.title,
          category: i.category,
          brand: null,
          modelOrEdition: null,
          primaryColor: 'Black',
          secondaryColors: [],
          materials: [],
          distinctiveFeatures: [],
          microWear: { scratches: [], dents: [], stickers: [], customMarkings: [], wearSummary: 'None' },
          conditionNotes: 'Good',
          visibleTextOrIdentifiers: [],
          privateProofCues: [],
          searchKeywords: ['test'],
          visualSummary: 'Test item',
        }),
        embedItem: async () => [0.5, 0.5, 0.5],
        compareItemPair: async (i) => ({
          candidateItemId: i.candidateItem.id,
          visualSimilarity: 0.2,
          semanticSimilarity: 0.2,
          sharedTraits: [],
          discrepancies: [],
          verdictSummary: 'None',
        }),
        runMatchingDetectiveAgent: async () => ({ assessments: [], toolsInvoked: [], agentNotes: 'Done' }),
        generateVerificationQuestions: async () => [
          {
            id: 'q1',
            prompt: 'Describe inside detail?',
            category: 'hidden_content',
            hint: null,
            expectedAnswer: 'Blue',
            acceptableKeywords: ['blue'],
          },
        ],
        evaluateVerificationAnswers: async () => ({
          overallScore: 0.9,
          passed: true,
          insufficientEvidence: false,
          confidence: 'high',
          summaryRationale: 'Matched',
          perQuestionResults: [{ questionId: 'q1', score: 0.9, matched: true, reasoning: 'ok' }],
          evaluatedAt: new Date().toISOString(),
        }),
      },
    });

    try {
      const maya = request.agent(app);
      const arjun = request.agent(app);
      await maya.post('/api/auth/demo-login').send({ userId: 'demo-maya-lin' }).expect(200);
      await arjun.post('/api/auth/demo-login').send({ userId: 'demo-arjun-patel' }).expect(200);

      const signRes = await maya
        .post('/api/uploads/sign')
        .send({ mimeType: 'image/png', sizeBytes: pngBytes.length })
        .expect(200);
      expect(signRes.body.mode).toBe('signed');
      expect(signRes.body.objectPath).toContain('staged/demo-maya-lin/');

      // Simulate client PUT directly to staged Supabase Storage object
      objects.set(signRes.body.objectPath as string, { body: pngBytes, contentType: 'image/png' });

      // Cross-user attempt to claim Maya's staged image must be forbidden (403)
      await arjun
        .post('/api/items')
        .field('type', 'lost')
        .field('title', 'Attempted Hijack Item')
        .field('category', 'electronics')
        .field('description', 'Attempt to attach another user signed image upload.')
        .field('occurredAt', '2026-12-10T09:00:00.000Z')
        .field('placeName', 'Campus North')
        .field('lat', '17.4449')
        .field('lng', '78.3498')
        .field('uploadedImagePath', signRes.body.objectPath as string)
        .expect(403);

      // Legitimate owner attaches staged image -> validated, promoted to private items/, staged object deleted
      const created = await maya
        .post('/api/items')
        .field('type', 'lost')
        .field('title', 'Signed Upload Verified Keychain')
        .field('category', 'keys')
        .field('description', 'Lost brass keychain uploaded via authorized signed storage flow.')
        .field('occurredAt', '2026-12-10T09:00:00.000Z')
        .field('placeName', 'NIAT Library')
        .field('lat', '17.4449')
        .field('lng', '78.3498')
        .field('uploadedImagePath', signRes.body.objectPath as string)
        .expect(201);

      expect(created.body.item.imageUrl).toBe(`/api/items/${created.body.item.id}/image`);
      expect(objects.has(signRes.body.objectPath as string)).toBe(false);

      const fetchedImg = await request(app)
        .get(created.body.item.imageUrl as string)
        .expect(200);
      expect(fetchedImg.body.equals(pngBytes)).toBe(true);
    } finally {
      await repo.close();
    }
  });
});
