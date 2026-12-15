import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHttpHandler } from './http-layer.js';
import { loadConfig, SCHEMA_VERSION } from './config.js';
import { LeaderboardService } from './leaderboard-service.js';
import { createLogger } from './logger.js';
import { Repository } from './repository.js';
import { RoundService } from './round-service.js';
import { VerificationApi } from './verification-api.js';

export function createApp(overrides = {}, { logger = createLogger(), clock } = {}) {
  const config = loadConfig(process.env, overrides);
  const repository = Repository.open({ dbPath: config.dbPath, schemaPath: config.schemaPath });
  const roundService = new RoundService({ repository, config, logger, ...(clock ? { clock } : {}) });
  const leaderboardService = new LeaderboardService({ repository, ...(clock ? { clock } : {}) });
  const verificationApi = new VerificationApi({ repository });
  const handler = createHttpHandler({ config, repository, roundService, leaderboardService, verificationApi, logger });
  const server = http.createServer(handler);

  return {
    config,
    repository,
    roundService,
    leaderboardService,
    verificationApi,
    server,
    logger,
    async listen() {
      await new Promise((resolve, reject) => {
        const onError = (error) => reject(error);
        server.once('error', onError);
        server.listen(config.port, config.host, () => {
          server.off('error', onError);
          resolve();
        });
      });
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : config.port;
      return { port, url: `http://${config.host}:${port}` };
    },
    async close() {
      await new Promise((resolve) => {
        if (server.listening) server.close(() => resolve());
        else resolve();
      });
      try {
        repository.close();
      } catch {
        // ignore
      }
    },
  };
}

async function main() {
  const logger = createLogger();
  const app = createApp({}, { logger });
  const { port, url } = await app.listen();
  logger.info({
    event: 'server.started',
    port,
    url,
    dbPath: app.config.dbPath,
    schemaVersion: SCHEMA_VERSION,
    maxBodyBytes: app.config.maxBodyBytes,
    durationToleranceMs: app.config.durationToleranceMs,
  });
  const shutdown = async () => {
    try {
      await app.close();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error?.stack ?? error}\n`);
    process.exit(1);
  });
}
