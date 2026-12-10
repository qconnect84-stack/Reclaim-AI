import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import type { Repository, UserRecord } from '../storage/repository.js';

export const GOOGLE_CALLBACK_PATH = '/api/auth/google/callback';
const TRANSACTION_COOKIE = 'reclaim_google_oauth';
const TRANSACTION_TTL = 10 * 60 * 1000;
const issuer = 'https://accounts.google.com/o/oauth2/v2/auth';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  appOrigin: string;
}

const OAUTH_PLACEHOLDER_PATTERN = /^(?:your[_-]?client[_-]?(?:id|secret)|replace-with|changeme|placeholder)/i;

export function readGoogleOAuthConfig(env: NodeJS.ProcessEnv, appOrigin: string, isProduction: boolean): GoogleOAuthConfig | null {
  const clientId = env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  if (
    !clientId ||
    !clientSecret ||
    OAUTH_PLACEHOLDER_PATTERN.test(clientId) ||
    OAUTH_PLACEHOLDER_PATTERN.test(clientSecret)
  ) {
    return null;
  }
  const site = new URL(appOrigin);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(site.hostname);
  if (site.username || site.password || (site.protocol !== 'https:' && !(site.protocol === 'http:' && !isProduction && loopback))) {
    throw new Error('Google sign-in requires an HTTPS APP_ORIGIN or a local HTTP loopback origin in development.');
  }
  return { clientId, clientSecret, redirectUri: new URL(GOOGLE_CALLBACK_PATH, site.origin).href, appOrigin: site.origin };
}

const randomToken = () => crypto.randomBytes(32).toString('base64url');
const transactionSchema = z.object({
  state: z.string().length(43), nonce: z.string().length(43), verifier: z.string().length(43), exp: z.number(),
});

function sign(value: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(`reclaim-google-oauth:${value}`).digest('base64url');
}

function equal(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function cookieOptions(secure: boolean) {
  return { httpOnly: true, sameSite: 'lax' as const, secure, path: GOOGLE_CALLBACK_PATH };
}

export function beginGoogleSignIn(res: Response, config: GoogleOAuthConfig, secret: string) {
  const transaction = { state: randomToken(), nonce: randomToken(), verifier: randomToken(), exp: Date.now() + TRANSACTION_TTL };
  const encoded = Buffer.from(JSON.stringify(transaction)).toString('base64url');
  res.cookie(TRANSACTION_COOKIE, `${encoded}.${sign(encoded, secret)}`, {
    ...cookieOptions(config.appOrigin.startsWith('https:')), maxAge: TRANSACTION_TTL,
  });
  const url = new URL(issuer);
  url.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.redirectUri, response_type: 'code', scope: 'openid email profile',
    state: transaction.state, nonce: transaction.nonce,
    code_challenge: crypto.createHash('sha256').update(transaction.verifier).digest('base64url'), code_challenge_method: 'S256',
  }).toString();
  res.redirect(303, url.href);
}

export function consumeGoogleTransaction(req: Request, res: Response, config: GoogleOAuthConfig, secret: string) {
  const cookie: unknown = req.cookies?.[TRANSACTION_COOKIE];
  res.clearCookie(TRANSACTION_COOKIE, cookieOptions(config.appOrigin.startsWith('https:')));
  if (typeof cookie !== 'string' || typeof req.query.state !== 'string') return null;
  const [value, signature, extra] = cookie.split('.');
  if (!value || !signature || extra !== undefined || !equal(signature, sign(value, secret))) return null;
  try {
    const result = transactionSchema.safeParse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
    if (!result.success || result.data.exp < Date.now() || !equal(result.data.state, req.query.state)) return null;
    return result.data;
  } catch { return null; }
}

const identitySchema = z.object({ sub: z.string().min(1).max(255), email: z.string().email().max(254), email_verified: z.literal(true), name: z.string().optional(), nonce: z.string() });
type VerifiedGoogleIdentity = z.infer<typeof identitySchema>;

export async function verifyGoogleIdentity(code: string, transaction: { verifier: string; nonce: string }, config: GoogleOAuthConfig) {
  const response = await fetch(tokenEndpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({ code, client_id: config.clientId, client_secret: config.clientSecret,
      redirect_uri: config.redirectUri, grant_type: 'authorization_code', code_verifier: transaction.verifier }),
  });
  if (!response.ok) throw new Error('Google code exchange failed.');
  const { id_token: idToken } = z.object({ id_token: z.string().min(1) }).parse(await response.json());
  const client = new OAuth2Client(config.clientId);
  const ticket = await client.verifyIdToken({ idToken, audience: config.clientId });
  const identity = identitySchema.parse(ticket.getPayload());
  if (!equal(identity.nonce, transaction.nonce)) throw new Error('Google identity does not match the request.');
  return identity;
}

export async function resolveGoogleAccount(repo: Repository, identity: Pick<VerifiedGoogleIdentity, 'sub' | 'email' | 'name'>): Promise<UserRecord | null> {
  const id = `google_${crypto.createHash('sha256').update(identity.sub).digest('hex')}`;
  const existing = await repo.findUserById(id);
  if (existing) return existing;
  const email = identity.email.toLowerCase();
  // Existing password and steward accounts need a separate authenticated linking flow.
  if (await repo.findUserByEmail(email)) return null;
  const user: UserRecord = { id, email, name: (identity.name?.trim() || 'ReClaim member').slice(0, 80),
    passwordHash: '', role: 'member', isDemo: false, createdAt: new Date().toISOString() };
  try {
    await repo.createUser(user);
    return user;
  } catch (error) {
    const created = await repo.findUserById(id);
    if (created) return created;
    if (await repo.findUserByEmail(email)) return null;
    throw error;
  }
}
