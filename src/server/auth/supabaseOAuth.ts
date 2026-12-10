import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Repository, UserRecord } from '../storage/repository.js';

export const SUPABASE_CALLBACK_PATH = '/api/auth/supabase/callback';
const TRANSACTION_COOKIE = 'reclaim_supabase_oauth';
const TRANSACTION_TTL_MS = 10 * 60 * 1000;

export type SupabaseOAuthProvider = 'google' | 'github';

const ALLOWED_PROVIDERS: ReadonlySet<string> = new Set<SupabaseOAuthProvider>([
  'google',
  'github',
]);

export interface SupabaseOAuthConfig {
  supabaseUrl: string;
  apiKey: string;
  jwksUrl: string;
  redirectUri: string;
  appOrigin: string;
  providers: SupabaseOAuthProvider[];
}

const MASKED_PATTERN = /[•*]{3,}/;

function parseProviders(raw: string | undefined): SupabaseOAuthProvider[] {
  const list = (raw ?? 'google')
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter((p): p is SupabaseOAuthProvider => ALLOWED_PROVIDERS.has(p));
  return list.length > 0 ? Array.from(new Set(list)) : ['google'];
}

export function readSupabaseOAuthConfig(
  env: NodeJS.ProcessEnv,
  appOrigin: string,
  isProduction: boolean,
): SupabaseOAuthConfig | null {
  const rawUrl = env.SUPABASE_URL?.trim();
  const apiKey =
    env.SUPABASE_PUBLISHABLE_KEY?.trim() ||
    env.SUPABASE_ANON_KEY?.trim() ||
    '';

  if (!rawUrl || !apiKey || MASKED_PATTERN.test(apiKey)) {
    return null;
  }

  let supabaseUrl: string;
  try {
    const parsedSupabase = new URL(rawUrl);
    if (parsedSupabase.protocol !== 'https:' && parsedSupabase.protocol !== 'http:') {
      return null;
    }
    supabaseUrl = parsedSupabase.origin;
  } catch {
    return null;
  }

  const site = new URL(appOrigin);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(site.hostname);
  if (
    site.username ||
    site.password ||
    (site.protocol !== 'https:' && !(site.protocol === 'http:' && !isProduction && loopback))
  ) {
    throw new Error(
      'Supabase OAuth requires an HTTPS APP_ORIGIN or a local HTTP loopback origin in development.',
    );
  }

  const rawJwks = env.SUPABASE_JWKS_URL?.trim();
  let jwksUrl = `${supabaseUrl}/auth/v1/.well-known/jwks.json`;
  if (rawJwks) {
    try {
      const parsedJwks = new URL(rawJwks);
      if (parsedJwks.protocol === 'https:' || (parsedJwks.protocol === 'http:' && !isProduction)) {
        jwksUrl = parsedJwks.href;
      }
    } catch {
      // Ignore malformed custom SUPABASE_JWKS_URL and use standard GoTrue JWKS path
    }
  }

  return {
    supabaseUrl,
    apiKey,
    jwksUrl,
    redirectUri: new URL(SUPABASE_CALLBACK_PATH, site.origin).href,
    appOrigin: site.origin,
    providers: parseProviders(env.SUPABASE_OAUTH_PROVIDERS),
  };
}

const randomToken = () => crypto.randomBytes(32).toString('base64url');

const transactionSchema = z.object({
  state: z.string().length(43),
  verifier: z.string().length(43),
  provider: z.enum(['google', 'github']),
  exp: z.number(),
});

function sign(value: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`reclaim-supabase-oauth:${value}`)
    .digest('base64url');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function cookieOptions(secure: boolean) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure,
    path: SUPABASE_CALLBACK_PATH,
  };
}

export function beginSupabaseSignIn(
  res: Response,
  config: SupabaseOAuthConfig,
  secret: string,
  requestedProvider?: string,
): void {
  const provider: SupabaseOAuthProvider =
    requestedProvider && config.providers.includes(requestedProvider as SupabaseOAuthProvider)
      ? (requestedProvider as SupabaseOAuthProvider)
      : (config.providers[0] ?? 'google');

  const transaction = {
    state: randomToken(),
    verifier: randomToken(),
    provider,
    exp: Date.now() + TRANSACTION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(transaction)).toString('base64url');
  res.cookie(TRANSACTION_COOKIE, `${encoded}.${sign(encoded, secret)}`, {
    ...cookieOptions(config.appOrigin.startsWith('https:')),
    maxAge: TRANSACTION_TTL_MS,
  });

  const redirectTo = new URL(config.redirectUri);
  redirectTo.searchParams.set('state', transaction.state);

  const authUrl = new URL(`${config.supabaseUrl}/auth/v1/authorize`);
  authUrl.search = new URLSearchParams({
    provider,
    redirect_to: redirectTo.href,
    code_challenge: crypto
      .createHash('sha256')
      .update(transaction.verifier)
      .digest('base64url'),
    code_challenge_method: 's256',
  }).toString();

  res.redirect(303, authUrl.href);
}

export function consumeSupabaseTransaction(
  req: Request,
  res: Response,
  config: SupabaseOAuthConfig,
  secret: string,
): z.infer<typeof transactionSchema> | null {
  const cookie: unknown = req.cookies?.[TRANSACTION_COOKIE];
  res.clearCookie(TRANSACTION_COOKIE, cookieOptions(config.appOrigin.startsWith('https:')));

  if (typeof cookie !== 'string') return null;
  const [value, signature, extra] = cookie.split('.');
  if (!value || !signature || extra !== undefined || !timingSafeEqualStr(signature, sign(value, secret))) {
    return null;
  }

  try {
    const parsed = transactionSchema.safeParse(
      JSON.parse(Buffer.from(value, 'base64url').toString('utf8')),
    );
    if (!parsed.success || parsed.data.exp < Date.now()) {
      return null;
    }
    if (typeof req.query.state === 'string' && !timingSafeEqualStr(parsed.data.state, req.query.state)) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

interface JsonWebKeyEntry {
  kid?: string;
  kty: string;
  alg?: string;
  use?: string;
  crv?: string;
  x?: string;
  y?: string;
  n?: string;
  e?: string;
}

const jwksCache = new Map<string, { keys: JsonWebKeyEntry[]; expiresAtMs: number }>();

export function clearSupabaseJwksCache(): void {
  jwksCache.clear();
}

async function fetchJwksKeys(
  jwksUrl: string,
  forceRefresh = false,
): Promise<{ keys: JsonWebKeyEntry[]; fromCache: boolean }> {
  const cached = jwksCache.get(jwksUrl);
  if (!forceRefresh && cached && cached.expiresAtMs > Date.now()) {
    return { keys: cached.keys, fromCache: true };
  }
  const res = await fetch(jwksUrl, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`Unable to fetch Supabase JWKS (${res.status}).`);
  }
  const body = z
    .object({
      keys: z.array(
        z
          .object({
            kid: z.string().optional(),
            kty: z.string(),
            alg: z.string().optional(),
            use: z.string().optional(),
            crv: z.string().optional(),
            x: z.string().optional(),
            y: z.string().optional(),
            n: z.string().optional(),
            e: z.string().optional(),
          })
          .passthrough(),
      ),
    })
    .parse(await res.json());

  jwksCache.set(jwksUrl, {
    keys: body.keys,
    expiresAtMs: Date.now() + 5 * 60 * 1000,
  });
  return { keys: body.keys, fromCache: false };
}

const JwtHeaderSchema = z.object({
  alg: z.enum(['ES256', 'RS256']),
  kid: z.string().optional(),
});

const SupabaseJwtClaimsSchema = z.object({
  sub: z.string().min(1).max(255),
  email: z.string().email().max(254).optional(),
  iss: z.string().min(1),
  exp: z.number(),
  user_metadata: z
    .object({
      email_verified: z.boolean().optional(),
      full_name: z.string().optional(),
      name: z.string().optional(),
    })
    .passthrough()
    .optional(),
});

const SupabaseTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  user: z
    .object({
      id: z.string().min(1),
      email: z.string().email().optional(),
      email_confirmed_at: z.string().nullable().optional(),
      confirmed_at: z.string().nullable().optional(),
      user_metadata: z
        .object({
          email_verified: z.boolean().optional(),
          full_name: z.string().optional(),
          name: z.string().optional(),
        })
        .passthrough()
        .optional(),
    })
    .optional(),
});

export interface VerifiedSupabaseIdentity {
  sub: string;
  email: string;
  name?: string;
}

async function verifyAccessTokenAgainstJwks(
  jwt: string,
  jwksUrl: string,
  expectedIssuer: string,
): Promise<z.infer<typeof SupabaseJwtClaimsSchema>> {
  const parts = jwt.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new Error('Malformed Supabase JWT token.');
  }
  const [rawHeader, rawPayload, rawSig] = parts;
  const header = JwtHeaderSchema.parse(
    JSON.parse(Buffer.from(rawHeader, 'base64url').toString('utf8')),
  );

  const pickKey = (list: JsonWebKeyEntry[]) =>
    header.kid
      ? list.find((k) => k.kid === header.kid)
      : list.length === 1
        ? list[0]
        : undefined;

  const verifyWithJwk = (entry: JsonWebKeyEntry): boolean => {
    const publicKey = crypto.createPublicKey({
      key: entry as unknown as crypto.JsonWebKey,
      format: 'jwk',
    });
    const signingInput = Buffer.from(`${rawHeader}.${rawPayload}`, 'utf8');
    const signature = Buffer.from(rawSig, 'base64url');
    return header.alg === 'ES256'
      ? crypto.verify(
          'sha256',
          signingInput,
          { key: publicKey, dsaEncoding: 'ieee-p1363' },
          signature,
        )
      : crypto.verify('RSA-SHA256', signingInput, publicKey, signature);
  };

  let fetched = await fetchJwksKeys(jwksUrl, false);
  let matching = pickKey(fetched.keys);
  let refreshed = !fetched.fromCache;

  if (!matching && !refreshed) {
    fetched = await fetchJwksKeys(jwksUrl, true);
    matching = pickKey(fetched.keys);
    refreshed = true;
  }
  if (!matching) {
    throw new Error('Matching Supabase JWK signing key not found.');
  }

  let signatureValid = verifyWithJwk(matching);
  if (!signatureValid && !refreshed) {
    fetched = await fetchJwksKeys(jwksUrl, true);
    const refreshedMatch = pickKey(fetched.keys);
    if (refreshedMatch) {
      signatureValid = verifyWithJwk(refreshedMatch);
    }
  }

  if (!signatureValid) {
    throw new Error('Supabase access token signature verification failed.');
  }

  const claims = SupabaseJwtClaimsSchema.parse(
    JSON.parse(Buffer.from(rawPayload, 'base64url').toString('utf8')),
  );
  if (claims.exp <= Math.floor(Date.now() / 1000)) {
    throw new Error('Supabase access token expired.');
  }
  const normalizedIss = claims.iss.replace(/\/+$/, '');
  if (normalizedIss !== `${expectedIssuer}/auth/v1`) {
    throw new Error('Supabase access token issuer mismatch.');
  }
  return claims;
}

export async function verifySupabasePkceIdentity(
  code: string,
  transaction: { verifier: string },
  config: SupabaseOAuthConfig,
): Promise<VerifiedSupabaseIdentity> {
  const tokenRes = await fetch(`${config.supabaseUrl}/auth/v1/token?grant_type=pkce`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: {
      'Content-Type': 'application/json',
      apikey: config.apiKey,
    },
    body: JSON.stringify({
      auth_code: code,
      code_verifier: transaction.verifier,
    }),
  });

  if (!tokenRes.ok) {
    throw new Error(`Supabase PKCE exchange failed (${tokenRes.status}).`);
  }

  const tokenPayload = SupabaseTokenResponseSchema.parse(await tokenRes.json());
  const claims = await verifyAccessTokenAgainstJwks(
    tokenPayload.access_token,
    config.jwksUrl,
    config.supabaseUrl,
  );

  if (tokenPayload.user && tokenPayload.user.id !== claims.sub) {
    throw new Error('Supabase user subject mismatch.');
  }

  const email = (claims.email || tokenPayload.user?.email || '').trim().toLowerCase();
  const isEmailVerified =
    claims.user_metadata?.email_verified === true ||
    tokenPayload.user?.user_metadata?.email_verified === true ||
    Boolean(tokenPayload.user?.email_confirmed_at) ||
    Boolean(tokenPayload.user?.confirmed_at);

  if (!email || !isEmailVerified) {
    throw new Error('Verified email address is required from Supabase OAuth.');
  }

  const displayName =
    claims.user_metadata?.full_name ||
    claims.user_metadata?.name ||
    tokenPayload.user?.user_metadata?.full_name ||
    tokenPayload.user?.user_metadata?.name;

  return {
    sub: claims.sub,
    email,
    name: displayName,
  };
}

export async function resolveSupabaseAccount(
  repo: Repository,
  identity: VerifiedSupabaseIdentity,
): Promise<UserRecord | null> {
  const id = `supabase_${crypto.createHash('sha256').update(identity.sub).digest('hex')}`;
  const existing = await repo.findUserById(id);
  if (existing) return existing;

  const email = identity.email.toLowerCase();
  // Existing password, demo, steward, or direct-Google accounts require explicit linking instead of implicit merge
  if (await repo.findUserByEmail(email)) {
    return null;
  }

  const user: UserRecord = {
    id,
    email,
    name: (identity.name?.trim() || 'ReClaim member').slice(0, 80),
    passwordHash: '',
    role: 'member',
    isDemo: false,
    createdAt: new Date().toISOString(),
  };

  try {
    await repo.createUser(user);
    return user;
  } catch (err) {
    const created = await repo.findUserById(id);
    if (created) return created;
    if (await repo.findUserByEmail(email)) return null;
    throw err;
  }
}
