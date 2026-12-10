import { Router } from 'express';
import type { AppConfig } from '../config.js';

export function createHealthRouter(config: AppConfig): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    const signedUploadsEnabled = Boolean(
      config.storageMode === 'supabase' &&
        config.supabaseUrl &&
        config.supabaseServiceRoleKey,
    );

    res.json({
      ok: true,
      service: 'reclaim-ai',
      aiConfigured: Boolean(config.geminiApiKey),
      reasoningModel: config.geminiReasoningModel,
      embeddingModel: config.geminiEmbeddingModel,
      storageMode: config.storageMode,
      signedUploadsEnabled,
      aiExecution: config.isVercel ? 'bounded-request-manual-retry' : 'synchronous',
      durableAiWorker: false,
      realtimeMode: config.isVercel ? 'polling' : 'sse',
      demoUsersEnabled: config.enableDemoUsers,
      locationIntelligence: {
        provider: 'openstreetmap-leaflet',
        geocodingEnabled: true,
        spatialDatabaseQueries: config.storageMode === 'supabase',
      },
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
