import crypto from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { LoginRequestSchema, RegisterRequestSchema, type UserPublic } from '../../shared/schemas.js';
import {
  clearSessionCookie,
  hashPassword,
  setSessionCookie,
  verifyPassword,
  type AuthenticatedRequest,
} from '../auth/session.js';
import type { AppConfig } from '../config.js';
import { beginGoogleSignIn, consumeGoogleTransaction, resolveGoogleAccount, verifyGoogleIdentity } from '../auth/google.js';
import {
  beginSupabaseSignIn,
  consumeSupabaseTransaction,
  resolveSupabaseAccount,
  verifySupabasePkceIdentity,
} from '../auth/supabaseOAuth.js';
import { DistributedRateLimitStore } from '../security/rateLimitStore.js';
import type { Repository, UserRecord } from '../storage/repository.js';

function toUserPublic(u: UserRecord): UserPublic {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    createdAt: u.createdAt,
  };
}

export function createAuthRouter(repo: Repository, config: AppConfig): Router {
  const router = Router();

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    store: new DistributedRateLimitStore(repo, 'auth'),
    message: { error: 'Too many authentication attempts. Please wait and try again.' },
  });

  router.get('/auth/me', async (req: AuthenticatedRequest, res, next) => {
    try {
      const demoUsers = config.enableDemoUsers ? await repo.listDemoUsers() : [];
      res.json({
        user: req.user ?? null,
        demoUsers,
        demoUsersEnabled: config.enableDemoUsers,
        googleLoginEnabled: Boolean(config.googleOAuth),
        supabaseLoginEnabled: Boolean(config.supabaseOAuth),
        supabaseProviders: config.supabaseOAuth?.providers ?? [],
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/auth/google/start', authLimiter, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!config.googleOAuth) {
      res.redirect(303, '/?google_login=unavailable');
      return;
    }
    beginGoogleSignIn(res, config.googleOAuth, config.sessionSecret);
  });

  router.get('/auth/google/callback', authLimiter, async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    const oauth = config.googleOAuth;
    if (!oauth) { res.redirect(303, '/?google_login=unavailable'); return; }
    const transaction = consumeGoogleTransaction(req, res, oauth, config.sessionSecret);
    if (!transaction) { res.redirect(303, '/?google_login=retry'); return; }
    if (req.query.error === 'access_denied') { res.redirect(303, '/?google_login=cancelled'); return; }
    if (typeof req.query.code !== 'string' || !req.query.code || req.query.code.length > 2048) {
      res.redirect(303, '/?google_login=retry'); return;
    }
    try {
      const identity = await verifyGoogleIdentity(req.query.code, transaction, oauth);
      const user = await resolveGoogleAccount(repo, identity);
      if (!user) { res.redirect(303, '/?google_login=existing_account'); return; }
      setSessionCookie(res, toUserPublic(user), config.sessionSecret, config.isProduction || oauth.appOrigin.startsWith('https:'));
      res.redirect(303, '/');
    } catch {
      res.redirect(303, '/?google_login=retry');
    }
  });

  router.get('/auth/supabase/start', authLimiter, (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!config.supabaseOAuth) {
      res.redirect(303, '/?supabase_login=unavailable');
      return;
    }
    const provider =
      typeof req.query.provider === 'string' ? req.query.provider : undefined;
    beginSupabaseSignIn(res, config.supabaseOAuth, config.sessionSecret, provider);
  });

  router.get('/auth/supabase/callback', authLimiter, async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    const supabaseOAuth = config.supabaseOAuth;
    if (!supabaseOAuth) {
      res.redirect(303, '/?supabase_login=unavailable');
      return;
    }
    const transaction = consumeSupabaseTransaction(
      req,
      res,
      supabaseOAuth,
      config.sessionSecret,
    );
    if (!transaction) {
      res.redirect(303, '/?supabase_login=retry');
      return;
    }
    if (req.query.error === 'access_denied') {
      res.redirect(303, '/?supabase_login=cancelled');
      return;
    }
    if (typeof req.query.code !== 'string' || !req.query.code || req.query.code.length > 2048) {
      res.redirect(303, '/?supabase_login=retry');
      return;
    }
    try {
      const identity = await verifySupabasePkceIdentity(
        req.query.code,
        transaction,
        supabaseOAuth,
      );
      const user = await resolveSupabaseAccount(repo, identity);
      if (!user) {
        res.redirect(303, '/?supabase_login=existing_account');
        return;
      }
      setSessionCookie(
        res,
        toUserPublic(user),
        config.sessionSecret,
        config.isProduction || supabaseOAuth.appOrigin.startsWith('https:'),
      );
      res.redirect(303, '/');
    } catch {
      res.redirect(303, '/?supabase_login=retry');
    }
  });

  router.post('/auth/register', authLimiter, async (req, res, next) => {
    try {
      const parsed = RegisterRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration data.' });
        return;
      }

      const existing = await repo.findUserByEmail(parsed.data.email);
      if (existing) {
        res.status(409).json({ error: 'An account with that email already exists.' });
        return;
      }

      const newUser: UserRecord = {
        id: crypto.randomUUID(),
        name: parsed.data.name,
        email: parsed.data.email.toLowerCase(),
        passwordHash: hashPassword(parsed.data.password),
        role: 'member',
        isDemo: false,
        createdAt: new Date().toISOString(),
      };
      await repo.createUser(newUser);

      const pub = toUserPublic(newUser);
      setSessionCookie(res, pub, config.sessionSecret, config.isProduction);
      res.status(201).json({ user: pub });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/login', authLimiter, async (req, res, next) => {
    try {
      const parsed = LoginRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid email and password are required.' });
        return;
      }

      const user = await repo.findUserByEmail(parsed.data.email);
      if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      const pub = toUserPublic(user);
      setSessionCookie(res, pub, config.sessionSecret, config.isProduction);
      res.json({ user: pub });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/demo-login', authLimiter, async (req, res, next) => {
    try {
      if (!config.enableDemoUsers) {
        res.status(403).json({ error: 'Demo accounts are disabled in this environment.' });
        return;
      }

      const bodySchema = z.object({ userId: z.string().min(1) });
      const parsed = bodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'userId is required.' });
        return;
      }

      const user = await repo.findUserById(parsed.data.userId);
      if (!user || !user.isDemo) {
        res.status(404).json({ error: 'Demo user not found.' });
        return;
      }

      const pub = toUserPublic(user);
      setSessionCookie(res, pub, config.sessionSecret, config.isProduction);
      res.json({ user: pub });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/logout', (_req, res) => {
    clearSessionCookie(res, config.isProduction);
    res.json({ ok: true });
  });

  return router;
}
