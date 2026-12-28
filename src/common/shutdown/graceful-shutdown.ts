import type { Server } from 'http';

/** Process-wide flag read by the readiness probe while the instance drains. */
export const shutdownState = { draining: false };

interface ShutdownLogger {
  log(message: string): void;
  error(message: string): void;
}

export interface GracefulShutdownOptions {
  /** Time to keep serving after readiness fails, so load balancers notice. */
  drainDelayMs: number;
  /** Hard limit for the whole shutdown before the process is forced to exit. */
  timeoutMs: number;
  logger: ShutdownLogger;
  exit?: (code: number) => void;
}

interface ClosableApp {
  getHttpServer(): Server;
  close(): Promise<void>;
}

/** Stops accepting connections and resolves once in-flight requests finish. */
function closeHttpServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    // Keep-alive sockets become idle as their last response completes.
    const timer = setInterval(() => server.closeIdleConnections(), 250);
    server.close(() => {
      clearInterval(timer);
      resolve();
    });
    server.closeIdleConnections();
  });
}

/**
 * Nest's enableShutdownHooks() runs onModuleDestroy (which disconnects Prisma)
 * before it closes the HTTP server, breaking in-flight requests. This drains
 * HTTP first and only then runs the Nest lifecycle hooks.
 */
export function createShutdownHandler(
  app: ClosableApp,
  options: GracefulShutdownOptions,
): (signal: string) => Promise<void> {
  const { drainDelayMs, timeoutMs, logger } = options;
  const exit = options.exit ?? ((code: number) => process.exit(code));

  return async (signal) => {
    if (shutdownState.draining) return;
    shutdownState.draining = true;
    logger.log(`${signal} received, draining`);

    const forceTimer = setTimeout(() => {
      logger.error(`Shutdown exceeded ${timeoutMs}ms, forcing exit`);
      exit(1);
    }, timeoutMs);

    try {
      await new Promise((resolve) => setTimeout(resolve, drainDelayMs));
      await closeHttpServer(app.getHttpServer());
      await app.close();
      logger.log('Shutdown complete');
      clearTimeout(forceTimer);
      exit(0);
    } catch (error) {
      clearTimeout(forceTimer);
      logger.error(`Shutdown failed: ${(error as Error).message}`);
      exit(1);
    }
  };
}

export function setupGracefulShutdown(
  app: ClosableApp,
  options: GracefulShutdownOptions,
): void {
  const handler = createShutdownHandler(app, options);
  process.on('SIGTERM', () => void handler('SIGTERM'));
  process.on('SIGINT', () => void handler('SIGINT'));
}
