import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const SCHEMA_VERSION = 1;
export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
export const DEFAULT_DURATION_TOLERANCE_MS = 2000;
export const LEADERBOARD_LIMIT = 10;

export function loadConfig(env = process.env, overrides = {}) {
  const portRaw = env.PORT ?? '3000';
  const parsedPort = Number.parseInt(portRaw, 10);
  const port = Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535 ? parsedPort : 3000;
  return {
    host: env.HOST || '127.0.0.1',
    port,
    dbPath: env.DB_PATH || path.join(projectRoot, 'data', 'app.db'),
    staticDir: path.join(projectRoot, 'public'),
    schemaPath: path.join(projectRoot, 'schema.sql'),
    maxBodyBytes: DEFAULT_MAX_BODY_BYTES,
    durationToleranceMs: DEFAULT_DURATION_TOLERANCE_MS,
    ...overrides,
  };
}
