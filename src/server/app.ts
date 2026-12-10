import compression from 'compression';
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
import type { AIProvider } from './ai/types.js';
import {
  SESSION_COOKIE_NAME,
  verifySessionToken,
  type AuthenticatedRequest,
} from './auth/session.js';
import type { AppConfig } from './config.js';
import { createAuthRouter } from './routes/auth.js';
import { createHealthRouter } from './routes/health.js';
import { createItemsRouter } from './routes/items.js';
import { createMatchesRouter } from './routes/matches.js';
import { createNotificationsRouter } from './routes/notifications.js';
import { InvalidImageError } from './security/fileValidation.js';
import type { MediaStore, Repository } from './storage/repository.js';

export interface AppRuntime {
  app: express.Express;
  orchestrator: DetectiveOrchestrator;
  events: DetectiveEventBus;
}

export function createApp(deps: {
  config: AppConfig;
  repo: Repository;
  media: MediaStore;
  ai: AIProvider | null;
  clientDistDir?: string;
}): AppRuntime {
  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          connectSrc: ["'self'"],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );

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
  app.use('/api', createNotificationsRouter(deps.repo, events));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  const clientDistDir =
    deps.clientDistDir ?? path.resolve(process.cwd(), 'dist/client');
  if (fs.existsSync(clientDistDir)) {
    app.use(express.static(clientDistDir, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/).*/, (_req, res) => {
      res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  }

  // Centralized safe error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DomainError || err instanceof InvalidImageError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    if (err instanceof multer.MulterError) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      res.status(status).json({ error: err.message });
      return;
    }

    const message =
      !deps.config.isProduction && err instanceof Error
        ? err.message
        : 'An unexpected server error occurred.';
    if (!deps.config.isProduction) {
      console.error('[ReClaim AI Server Error]', err);
    } else {
      console.error('[ReClaim AI Server Error]', err instanceof Error ? err.name : 'UnknownError');
    }
    res.status(500).json({ error: message });
  });

  return { app, orchestrator, events };
}
