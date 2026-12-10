import { createConfiguredRuntime } from './runtime.js';

async function bootstrap(): Promise<void> {
  const { app, config, repo, ai } = await createConfiguredRuntime();

  const server = app.listen(config.port, '0.0.0.0', () => {
    console.log(
      `[ReClaim AI] Listening on port ${config.port} | storage=${config.storageMode} | ai=${ai ? config.geminiReasoningModel : 'unconfigured'}`,
    );
  });

  const shutdown = async () => {
    server.close(async () => {
      await repo.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap().catch((err) => {
  console.error('[ReClaim AI] Fatal startup error:', err);
  process.exit(1);
});
