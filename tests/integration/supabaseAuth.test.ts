import crypto from 'node:crypto';
import cookieParser from 'cookie-parser';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '../../src/server/auth/session.js';
import { clearSupabaseJwksCache } from '../../src/server/auth/supabaseOAuth.js';
import { loadConfig } from '../../src/server/config.js';
import { createAuthRouter } from '../../src/server/routes/auth.js';
import { SqliteRepository } from '../../src/server/storage/sqliteRepository.js';

const SUPABASE_ORIGIN = 'https://demo-oauth.supabase.co';
const JWKS_URL = `${SUPABASE_ORIGIN}/auth/v1/.well-known/jwks.json`;

function signEs256Jwt(
  payload: Record<string, unknown>,
  privateKey: crypto.KeyObject,
  kid = 'test-es256-key-1',
): string {
  const headerB64 = Buffer.from(
    JSON.stringify({ alg: 'ES256', typ: 'JWT', kid }),
  ).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
  const sig = crypto.sign('sha256', signingInput, {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `${headerB64}.${payloadB64}.${sig.toString('base64url')}`;
}

async function createFixture(enabled = true) {
  const repo = new SqliteRepository(':memory:');
  await repo.init();
  const app = express();
  app.use(express.json(), cookieParser());
  const cfg = loadConfig({
    NODE_ENV: 'development',
    APP_ORIGIN: 'http://localhost:5173',
    STORAGE_MODE: 'local',
    ...(enabled
      ? {
          SUPABASE_URL: SUPABASE_ORIGIN,
          SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_demo_key_12345',
          SUPABASE_JWKS_URL: JWKS_URL,
          SUPABASE_OAUTH_PROVIDERS: 'google,github',
        }
      : {}),
  } as NodeJS.ProcessEnv);
  app.use('/api', createAuthRouter(repo, cfg));
  return { repo, agent: request.agent(app) };
}

afterEach(() => {
  clearSupabaseJwksCache();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Supabase PKCE OAuth with ES256 JWKS verification', () => {
  it('reports unavailable cleanly when Supabase URL/publishable key are missing', async () => {
    const { repo, agent } = await createFixture(false);
    try {
      const me = await agent.get('/api/auth/me').expect(200);
      expect(me.body.supabaseLoginEnabled).toBe(false);
      await agent
        .get('/api/auth/supabase/start')
        .expect(303)
        .expect('Location', '/?supabase_login=unavailable');
    } finally {
      await repo.close();
    }
  });

  it('completes Supabase PKCE exchange + JWKS ES256 verification and keeps account across logins', async () => {
    const { repo, agent } = await createFixture(true);
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'P-256',
    });
    const publicJwk = {
      ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
      kid: 'test-es256-key-1',
      alg: 'ES256',
      use: 'sig',
    };

    try {
      const me = await agent.get('/api/auth/me').expect(200);
      expect(me.body.supabaseLoginEnabled).toBe(true);
      expect(me.body.supabaseProviders).toEqual(['google', 'github']);

      let capturedChallenge = '';
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (url === JWKS_URL) {
            return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
          }
          if (url === `${SUPABASE_ORIGIN}/auth/v1/token?grant_type=pkce`) {
            const reqBody = JSON.parse(String(init?.body ?? '{}')) as {
              auth_code: string;
              code_verifier: string;
            };
            const computedChallenge = crypto
              .createHash('sha256')
              .update(reqBody.code_verifier)
              .digest('base64url');
            expect(computedChallenge).toBe(capturedChallenge);

            const accessToken = signEs256Jwt(
              {
                sub: 'supa-user-001',
                email: 'supa.member@example.com',
                iss: `${SUPABASE_ORIGIN}/auth/v1`,
                exp: Math.floor(Date.now() / 1000) + 3600,
                user_metadata: { email_verified: true, full_name: 'Supabase Member' },
              },
              privateKey,
            );
            return new Response(
              JSON.stringify({
                access_token: accessToken,
                user: {
                  id: 'supa-user-001',
                  email: 'supa.member@example.com',
                  email_confirmed_at: '2026-12-10T10:00:00Z',
                },
              }),
              { status: 200 },
            );
          }
          return new Response('Not found', { status: 404 });
        }),
      );

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const start = await agent
          .get('/api/auth/supabase/start?provider=google')
          .expect(303);
        const authUrl = new URL(start.headers.location!);
        expect(authUrl.origin).toBe(SUPABASE_ORIGIN);
        expect(authUrl.pathname).toBe('/auth/v1/authorize');
        expect(authUrl.searchParams.get('provider')).toBe('google');
        expect(authUrl.searchParams.get('code_challenge_method')).toBe('s256');
        capturedChallenge = authUrl.searchParams.get('code_challenge') ?? '';
        const redirectTo = new URL(authUrl.searchParams.get('redirect_to')!);
        expect(redirectTo.pathname).toBe('/api/auth/supabase/callback');
        const state = redirectTo.searchParams.get('state')!;

        const callback = await agent
          .get('/api/auth/supabase/callback')
          .query({ code: 'pkce-code-123', state })
          .expect(303)
          .expect('Location', '/');
        expect(JSON.stringify(callback.headers['set-cookie'])).toContain('reclaim_session=');

        const stored = await repo.findUserByEmail('supa.member@example.com');
        expect(stored).toMatchObject({
          role: 'member',
          isDemo: false,
          name: 'Supabase Member',
        });
        expect(stored?.id).toMatch(/^supabase_/);
      }
    } finally {
      await repo.close();
    }
  });

  it('rejects tampered JWT signatures, cancelled logins, and isolates existing password accounts', async () => {
    const { repo, agent } = await createFixture(true);
    const trusted = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const untrusted = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const publicJwk = {
      ...(trusted.publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
      kid: 'test-es256-key-1',
      alg: 'ES256',
      use: 'sig',
    };

    try {
      // Cancelled consent flow
      const s1 = await agent.get('/api/auth/supabase/start').expect(303);
      const st1 = new URL(new URL(s1.headers.location!).searchParams.get('redirect_to')!).searchParams.get('state')!;
      await agent
        .get('/api/auth/supabase/callback')
        .query({ error: 'access_denied', state: st1 })
        .expect(303)
        .expect('Location', '/?supabase_login=cancelled');

      // Forged signature rejected
      const s2 = await agent.get('/api/auth/supabase/start').expect(303);
      const st2 = new URL(new URL(s2.headers.location!).searchParams.get('redirect_to')!).searchParams.get('state')!;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (url === JWKS_URL) {
            return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
          }
          const badToken = signEs256Jwt(
            {
              sub: 'attacker-sub',
              email: 'attacker@example.com',
              iss: `${SUPABASE_ORIGIN}/auth/v1`,
              exp: Math.floor(Date.now() / 1000) + 3600,
              user_metadata: { email_verified: true },
            },
            untrusted.privateKey,
          );
          return new Response(JSON.stringify({ access_token: badToken }), { status: 200 });
        }),
      );
      const forgedRes = await agent
        .get('/api/auth/supabase/callback')
        .query({ code: 'bad-code', state: st2 })
        .expect(303)
        .expect('Location', '/?supabase_login=retry');
      expect(JSON.stringify(forgedRes.headers['set-cookie'])).not.toContain('reclaim_session=');

      // Existing email-password account stays isolated
      await repo.createUser({
        id: 'existing-pw-user',
        email: 'existing@example.com',
        name: 'Existing User',
        passwordHash: hashPassword('StrongPass123!'),
        role: 'member',
        isDemo: false,
        createdAt: new Date().toISOString(),
      });
      const s3 = await agent.get('/api/auth/supabase/start').expect(303);
      const st3 = new URL(new URL(s3.headers.location!).searchParams.get('redirect_to')!).searchParams.get('state')!;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (url === JWKS_URL) {
            return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
          }
          const validToken = signEs256Jwt(
            {
              sub: 'supa-collision',
              email: 'existing@example.com',
              iss: `${SUPABASE_ORIGIN}/auth/v1`,
              exp: Math.floor(Date.now() / 1000) + 3600,
              user_metadata: { email_verified: true },
            },
            trusted.privateKey,
          );
          return new Response(JSON.stringify({ access_token: validToken }), { status: 200 });
        }),
      );
      const collideRes = await agent
        .get('/api/auth/supabase/callback')
        .query({ code: 'collide-code', state: st3 })
        .expect(303)
        .expect('Location', '/?supabase_login=existing_account');
      expect(JSON.stringify(collideRes.headers['set-cookie'])).not.toContain('reclaim_session=');
    } finally {
      await repo.close();
    }
  });
});
