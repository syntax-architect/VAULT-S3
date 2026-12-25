import { loadConfig } from './config.js';
import { buildServer } from './server.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function main(): Promise<void> {
  const config = loadConfig();
  const app = await buildServer({ config });
  let shuttingDown = false;

  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    app.log.info({ signal }, 'Gracefully shutting down VaultS3 backend');

    const forceTimer = setTimeout(() => {
      app.log.error({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, 'Shutdown timeout exceeded; forcing exit');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceTimer.unref();

    try {
      await app.close();
      clearTimeout(forceTimer);
      app.log.info({ signal }, 'VaultS3 backend closed cleanly');
      process.exit(0);
    } catch (err) {
      clearTimeout(forceTimer);
      app.log.error({ err: err instanceof Error ? err.message : 'unknown' }, 'Shutdown error');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    { port: config.port, host: config.host, env: config.nodeEnv },
    'VaultS3 Forge Remote backend listening'
  );
}

main().catch((err) => {
  console.error('Fatal startup error:', err instanceof Error ? err.message : 'Unknown error');
  process.exit(1);
});
