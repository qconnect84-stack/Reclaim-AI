import { Router } from 'express';
import type { AppConfig } from '../config.js';

export function createHealthRouter(config: AppConfig): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'reclaim-ai',
      aiConfigured: Boolean(config.geminiApiKey),
      reasoningModel: config.geminiReasoningModel,
      embeddingModel: config.geminiEmbeddingModel,
      storageMode: config.storageMode,
      demoUsersEnabled: config.enableDemoUsers,
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
