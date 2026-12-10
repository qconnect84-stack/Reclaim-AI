import type { IncomingMessage, ServerResponse } from 'node:http';
import { withAiRequestBudget } from '../src/server/ai/requestBudget.js';
import { getServerRuntime } from '../src/server/runtime.js';
import { sanitizeErrorForLog } from '../src/server/security/redact.js';

function normalizeVercelApiUrl(req: IncomingMessage): void {
  const rawUrl = req.url || '/api/health';
  const parsed = new URL(rawUrl, 'http://localhost');
  const rewrittenPath = parsed.searchParams.get('__reclaim_path');

  if (rewrittenPath !== null) {
    parsed.searchParams.delete('__reclaim_path');
    const cleanRel = rewrittenPath.replace(/^\/+/, '');
    const qs = parsed.searchParams.toString();
    req.url = `/api${cleanRel ? `/${cleanRel}` : ''}${qs ? `?${qs}` : ''}`;
  } else if (rawUrl === '/api/index' || rawUrl.startsWith('/api/index?')) {
    const qs = parsed.searchParams.toString();
    req.url = `/api${qs ? `?${qs}` : ''}`;
  }
}

export const config = {
  api: {
    bodyParser: false,
  },
};

export default function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Includes cold-start initialization. Leaves time to persist a failed stage before maxDuration.
  return withAiRequestBudget(35_000, () => handleRequest(req, res));
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  normalizeVercelApiUrl(req);
  try {
    const { app } = await getServerRuntime();
    await new Promise<void>((resolve, reject) => {
      res.once('finish', () => resolve());
      res.once('close', () => resolve());
      app(req as unknown as Parameters<typeof app>[0], res as unknown as Parameters<typeof app>[1], (err?: unknown) => {
        if (err) reject(err);
        else resolve();
      });
    });
  } catch (err) {
    console.error('[ReClaim AI Vercel Handler Error]', sanitizeErrorForLog(err, true));
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'Server initialization failed.' }));
    }
  }
}