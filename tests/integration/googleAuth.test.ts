import cookieParser from 'cookie-parser';
import express from 'express';
import { OAuth2Client, LoginTicket, type TokenPayload, type VerifyIdTokenOptions } from 'google-auth-library';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/server/config.js';
import { createAuthRouter } from '../../src/server/routes/auth.js';
import { SqliteRepository } from '../../src/server/storage/sqliteRepository.js';
import { hashPassword } from '../../src/server/auth/session.js';

const env = {
  NODE_ENV: 'development', APP_ORIGIN: 'http://localhost:5173',
  GOOGLE_OAUTH_CLIENT_ID: 'reclaim-test.apps.googleusercontent.com',
  GOOGLE_OAUTH_CLIENT_SECRET: 'test-secret-only', STORAGE_MODE: 'local',
};
const tokenVerifier: { verifyIdToken(options: VerifyIdTokenOptions): Promise<LoginTicket> } = OAuth2Client.prototype;

async function fixture(googleEnabled = true) {
  const repo = new SqliteRepository(':memory:');
  await repo.init();
  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/api', createAuthRouter(repo, loadConfig(googleEnabled ? env : { ...env, GOOGLE_OAUTH_CLIENT_ID: '' })));
  return { repo, agent: request.agent(app) };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('Google sign-in', () => {
  it('reports when no Google client has been configured', async () => {
    const { repo, agent } = await fixture(false);
    try {
      expect((await agent.get('/api/auth/me').expect(200)).body.googleLoginEnabled).toBe(false);
      await agent.get('/api/auth/google/start').expect(303).expect('Location', '/?google_login=unavailable');
    } finally { await repo.close(); }
  });

  it('completes a verified Google sign-in and retains the same member account on return', async () => {
    const { repo, agent } = await fixture();
    try {
      expect((await agent.get('/api/auth/me').expect(200)).body.googleLoginEnabled).toBe(true);
      const exchange = vi.fn(async () => new Response(JSON.stringify({ id_token: 'test-identity-token' }), { status: 200 }));
      vi.stubGlobal('fetch', exchange);
      const readIdentity = vi.spyOn(tokenVerifier, 'verifyIdToken');
      for (let attempt = 0; attempt < 2; attempt++) {
        const begin = await agent.get('/api/auth/google/start').expect(303);
        const authorization = new URL(begin.headers.location!);
        expect(authorization.origin).toBe('https://accounts.google.com');
        expect(authorization.searchParams.get('redirect_uri')).toBe('http://localhost:5173/api/auth/google/callback');
        expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
        const payload = { sub: 'member-123', email: 'member@example.com', email_verified: true,
          name: 'A ReClaim Member', nonce: authorization.searchParams.get('nonce') } as TokenPayload;
        readIdentity.mockResolvedValueOnce(new LoginTicket('test-envelope', payload));
        const done = await agent.get('/api/auth/google/callback')
          .query({ code: 'test-authorization-code', state: authorization.searchParams.get('state') })
          .expect(303).expect('Location', '/');
        expect(JSON.stringify(done.headers['set-cookie'])).toContain('reclaim_session=');
        const registered = await repo.findUserByEmail('member@example.com');
        expect(registered).toMatchObject({ role: 'member', isDemo: false, passwordHash: '' });
        expect(registered?.id).toMatch(/^google_/);
      }
      expect(exchange).toHaveBeenCalledTimes(2);
    } finally { await repo.close(); }
  });

  it('keeps an existing password account separate and handles a cancelled sign-in', async () => {
    const { repo, agent } = await fixture();
    try {
      const first = await agent.get('/api/auth/google/start').expect(303);
      await agent.get('/api/auth/google/callback').query({ error: 'access_denied', state: new URL(first.headers.location!).searchParams.get('state') })
        .expect(303).expect('Location', '/?google_login=cancelled');
      const user = { id: 'password-member', email: 'owner@example.com', name: 'Owner', passwordHash: hashPassword('only-for-tests'),
        role: 'member' as const, isDemo: false, createdAt: new Date().toISOString() };
      await repo.createUser(user);
      const begin = await agent.get('/api/auth/google/start').expect(303);
      const url = new URL(begin.headers.location!);
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id_token: 'test-identity-token' }), { status: 200 })));
      vi.spyOn(tokenVerifier, 'verifyIdToken').mockResolvedValueOnce(new LoginTicket('test-envelope', {
        sub: 'another-account', email: user.email, email_verified: true, nonce: url.searchParams.get('nonce'),
      } as TokenPayload));
      const done = await agent.get('/api/auth/google/callback').query({ code: 'test-code', state: url.searchParams.get('state') })
        .expect(303).expect('Location', '/?google_login=existing_account');
      expect(JSON.stringify(done.headers['set-cookie'])).not.toContain('reclaim_session=');
      expect(await repo.findUserByEmail(user.email)).toEqual(user);
      await agent.post('/api/auth/login').send({ email: user.email, password: 'only-for-tests' }).expect(200);
    } finally { await repo.close(); }
  });
});
