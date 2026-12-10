import compression from 'compression';
import { withAiRequestBudget } from './ai/requestBudget.js';
import { AdmissionError } from './storage/admission.js';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import helmet from 'helmet';
import multer from 'multer';
import {
  DetectiveEventBus,
  DetectiveOrchestrator,
  DomainError,
} from './agents/orchestrator.js';
import {
  GeminiNotConfiguredError,
  GeminiRateLimitError,
  GeminiUnavailableError,
} from './ai/geminiProvider.js';
import type { AIProvider } from './ai/types.js';
import {
  SESSION_COOKIE_NAME,
  verifySessionToken,
  type AuthenticatedRequest,
} from './auth/session.js';
import type { AppConfig } from './config.js';
import { createAdminRouter } from './routes/admin.js';
import { createAuthRouter } from './routes/auth.js';
import { createHealthRouter } from './routes/health.js';
import { createItemsRouter } from './routes/items.js';
import { createLocationsRouter } from './routes/locations.js';
import { createMatchesRouter } from './routes/matches.js';
import { createNotificationsRouter } from './routes/notifications.js';
import { InvalidImageError } from './security/fileValidation.js';
import { redactSensitiveText, sanitizeErrorForLog } from './security/redact.js';
import type { MediaStore, Repository } from './storage/repository.js';

export interface AppRuntime {
  app: express.Express;
  orchestrator: DetectiveOrchestrator;
  events: DetectiveEventBus;
}

function getSafeSupabaseOrigin(rawUrl?: string | null): string | null {
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl).origin;
  } catch {
    return null;
  }
}

export function createApp(deps: {
  config: AppConfig;
  repo: Repository;
  media: MediaStore;
  ai: AIProvider | null;
  clientDistDir?: string;
}): AppRuntime {
  const app = express();
  if (deps.config.isVercel) {
    app.use('/api', (_req, _res, next) => withAiRequestBudget(35_000, next));
  }
  app.set('trust proxy', 1);

  const supabaseOrigin = getSafeSupabaseOrigin(deps.config.supabaseUrl);
  const connectSrc = ["'self'"];
  if (supabaseOrigin) {
    connectSrc.push(supabaseOrigin);
  }

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: [
            "'self'",
            'data:',
            'blob:',
            'https://tile.openstreetmap.org',
            'https://*.tile.openstreetmap.org',
          ],
          connectSrc,
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }),
  );

  // Strict origin/CORS enforcement supporting same-origin Vercel deployments + configured APP_ORIGIN
  const allowedOriginSet = new Set<string>(deps.config.allowedOrigins ?? []);
  try {
    allowedOriginSet.add(new URL(deps.config.appOrigin).origin);
  } catch {
    // ignore malformed origin
  }

  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const originHeader = req.header('origin');
    if (originHeader) {
      const host = req.get('host');
      const proto = req.protocol || 'http';
      const sameHostOrigin = host ? `${proto}://${host}` : '';
      const isTrusted =
        allowedOriginSet.has(originHeader) ||
        (Boolean(sameHostOrigin) && originHeader === sameHostOrigin) ||
        (!deps.config.isProduction &&
          (originHeader.startsWith('http://localhost:') ||
            originHeader.startsWith('http://127.0.0.1:')));

      if (!isTrusted) {
        res.status(403).json({ error: 'Cross-origin request blocked by CORS policy.' });
        return;
      }

      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Idempotency-Key',
      );
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Vary', 'Origin');

      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  app.use(
    compression({
      filter: (req, res) => {
        if (req.path === '/api/events') return false;
        return compression.filter(req, res);
      },
    }),
  );

  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  // Hydrate authenticated user from HMAC-signed HttpOnly session cookie
  app.use(async (req: AuthenticatedRequest, _res, next) => {
    try {
      const token = req.cookies?.[SESSION_COOKIE_NAME];
      if (typeof token === 'string' && token.length > 0) {
        const payload = verifySessionToken(token, deps.config.sessionSecret);
        if (payload) {
          const user = await deps.repo.findUserById(payload.userId);
          if (user) {
            req.user = {
              id: user.id,
              name: user.name,
              email: user.email,
              role: user.role,
              createdAt: user.createdAt,
            };
          }
        }
      }
      next();
    } catch (err) {
      next(err);
    }
  });

  const events = new DetectiveEventBus();
  const orchestrator = new DetectiveOrchestrator({
    repo: deps.repo,
    media: deps.media,
    ai: deps.ai,
    recoverySecret: deps.config.recoveryTokenSecret,
    events,
  });

  app.use('/api', createHealthRouter(deps.config));
  app.use('/api', createAuthRouter(deps.repo, deps.config));
  app.use('/api', createLocationsRouter({ repo: deps.repo }));
  app.use(
    '/api',
    createItemsRouter({
      repo: deps.repo,
      media: deps.media,
      orchestrator,
      recoverySecret: deps.config.recoveryTokenSecret,
    }),
  );
  app.use(
    '/api',
    createMatchesRouter({
      repo: deps.repo,
      orchestrator,
      recoverySecret: deps.config.recoveryTokenSecret,
    }),
  );
  app.use(
    '/api',
    createAdminRouter({
      repo: deps.repo,
      orchestrator,
      recoverySecret: deps.config.recoveryTokenSecret,
    }),
  );
  app.use(
    '/api',
    createNotificationsRouter(deps.repo, events, {
      isServerless: Boolean(deps.config.isVercel),
    }),
  );

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  const clientDistDir =
    deps.clientDistDir ?? path.resolve(process.cwd(), 'dist/client');
  if (!deps.config.isVercel && fs.existsSync(clientDistDir)) {
    app.use(express.static(clientDistDir, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/).*/, (_req, res) => {
      res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  }

  const secretValues = [
    deps.config.sessionSecret,
    deps.config.recoveryTokenSecret,
    deps.config.geminiApiKey,
    deps.config.googleOAuth?.clientSecret,
    deps.config.supabaseServiceRoleKey,
    deps.config.databaseUrl,
  ];

  // Centralized safe error handler with strict credential redaction
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (
      err instanceof DomainError || err instanceof AdmissionError ||
      err instanceof InvalidImageError ||
      err instanceof GeminiNotConfiguredError ||
      err instanceof GeminiRateLimitError ||
      err instanceof GeminiUnavailableError
    ) {
      res.status(err.statusCode).json({
        error: redactSensitiveText(err.message, secretValues),
      });
      return;
    }
    if (err instanceof multer.MulterError) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      res.status(status).json({ error: err.message });
      return;
    }

    const message =
      !deps.config.isProduction && err instanceof Error
        ? redactSensitiveText(err.message, secretValues)
        : 'An unexpected server error occurred.';
    console.error(
      '[ReClaim AI Server Error]',
      sanitizeErrorForLog(err, deps.config.isProduction, secretValues),
    );
    res.status(500).json({ error: message });
  });

  return { app, orchestrator, events };
}