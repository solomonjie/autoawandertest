import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { SCHEMA_VERSION } from './config.js';
import { AppError } from './errors.js';

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function methodNotAllowed(allowed) {
  return new AppError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', { allowed });
}

function isJsonContentType(req) {
  const contentType = req.headers['content-type'];
  if (typeof contentType !== 'string') return false;
  const mime = contentType.split(';')[0].trim().toLowerCase();
  return mime === 'application/json';
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const declaredLength = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      req.resume();
      reject(new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds the size limit.'));
      return;
    }
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.resume();
        reject(new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds the size limit.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

async function readJsonBody(req, maxBytes) {
  if (!isJsonContentType(req)) {
    throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.');
  }
  const buffer = await readBody(req, maxBytes);
  if (buffer.length === 0) {
    throw new AppError(400, 'INVALID_PAYLOAD', 'Request body must be valid JSON.');
  }
  let parsed;
  try {
    parsed = JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new AppError(400, 'INVALID_PAYLOAD', 'Request body must be valid JSON.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AppError(400, 'INVALID_PAYLOAD', 'Request body must be a JSON object.');
  }
  return parsed;
}

function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new AppError(404, 'NOT_FOUND', 'Route not found.');
  }
}

async function routeApi(req, url, deps) {
  const { config, repository, roundService, leaderboardService, verificationApi } = deps;
  const { pathname, searchParams } = url;
  const { method } = req;

  if (pathname === '/api/health') {
    if (method !== 'GET') throw methodNotAllowed(['GET']);
    repository.ping();
    return { status: 200, body: { status: 'ok', time: new Date().toISOString(), schemaVersion: SCHEMA_VERSION } };
  }

  if (pathname === '/api/leaderboard') {
    if (method !== 'GET') throw methodNotAllowed(['GET']);
    return { status: 200, body: leaderboardService.getLeaderboard() };
  }

  if (pathname === '/api/rounds') {
    if (method === 'GET') {
      return { status: 200, body: verificationApi.listRounds(searchParams) };
    }
    if (method === 'POST') {
      const body = await readJsonBody(req, config.maxBodyBytes);
      return { status: 201, body: roundService.createRound(body) };
    }
    throw methodNotAllowed(['GET', 'POST']);
  }

  const roundMatch = /^\/api\/rounds\/([^/]+)$/.exec(pathname);
  if (roundMatch) {
    const roundId = decodeSegment(roundMatch[1]);
    if (method === 'GET') {
      return { status: 200, body: verificationApi.getRound(roundId) };
    }
    throw methodNotAllowed(['GET']);
  }

  const actionMatch = /^\/api\/rounds\/([^/]+)\/(scores|finish|abort)$/.exec(pathname);
  if (actionMatch) {
    const roundId = decodeSegment(actionMatch[1]);
    const action = actionMatch[2];
    if (method !== 'POST') throw methodNotAllowed(['POST']);
    if (action === 'scores') {
      const body = await readJsonBody(req, config.maxBodyBytes);
      return roundService.recordScore(roundId, body);
    }
    if (action === 'finish') {
      const body = await readJsonBody(req, config.maxBodyBytes);
      return roundService.finishRound(roundId, body);
    }
    // abort 允许空体与任意 Content-Type（sendBeacon 默认 text/plain）
    await readBody(req, config.maxBodyBytes);
    await roundService.abortRound(roundId);
    return { status: 204, noContent: true };
  }

  throw new AppError(404, 'NOT_FOUND', 'Route not found.');
}

async function serveStatic(req, res, pathname, staticDir) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    throw methodNotAllowed(['GET', 'HEAD']);
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new AppError(404, 'NOT_FOUND', 'Resource not found.');
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    throw new AppError(404, 'NOT_FOUND', 'Resource not found.');
  }
  const segments = decoded.split('/');
  if (segments.some((segment) => segment === '..' || segment === '.' || (segment.length > 0 && segment.startsWith('.')))) {
    throw new AppError(404, 'NOT_FOUND', 'Resource not found.');
  }
  const relativePath = decoded === '/' ? '/index.html' : decoded;
  const root = path.resolve(staticDir);
  const filePath = path.resolve(root, `.${relativePath}`);
  if (filePath !== root && !filePath.startsWith(root + path.sep)) {
    throw new AppError(404, 'NOT_FOUND', 'Resource not found.');
  }
  const ext = path.extname(filePath).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(MIME_TYPES, ext)) {
    throw new AppError(404, 'NOT_FOUND', 'Resource not found.');
  }
  let data;
  try {
    data = await fsp.readFile(filePath);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new AppError(404, 'NOT_FOUND', 'Resource not found.');
    }
    throw error;
  }
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': MIME_TYPES[ext],
    'Content-Length': data.length,
    'Cache-Control': 'no-cache',
  });
  if (req.method === 'HEAD') res.end();
  else res.end(data);
}

export function createHttpHandler(deps) {
  const { config, logger } = deps;
  return async function handler(req, res) {
    const startedAt = Date.now();
    const requestId = randomUUID();
    let pathname = '/';
    let logged = false;
    const logRequest = (status) => {
      if (logged) return;
      logged = true;
      logger?.info({ requestId, method: req.method, path: pathname, status, latencyMs: Date.now() - startedAt });
    };
    try {
      let url;
      try {
        url = new URL(req.url ?? '/', 'http://localhost');
      } catch {
        throw new AppError(400, 'INVALID_PAYLOAD', 'Invalid request URL.');
      }
      pathname = url.pathname;
      if (pathname.startsWith('/api/')) {
        const result = await routeApi(req, url, deps);
        if (result && result.noContent) {
          res.writeHead(result.status, { ...SECURITY_HEADERS });
          res.end();
        } else {
          sendJson(res, result.status, result.body);
        }
        logRequest(result.status);
        return;
      }
      await serveStatic(req, res, pathname, config.staticDir);
      logRequest(res.statusCode);
    } catch (error) {
      if (error instanceof AppError) {
        if (error.status === 405 && Array.isArray(error.details?.allowed)) {
          res.setHeader('Allow', error.details.allowed.join(', '));
        }
        if (!res.headersSent) sendJson(res, error.status, error.toJSON());
        else {
          try {
            res.end();
          } catch {
            // ignore
          }
        }
        logRequest(error.status);
        return;
      }
      logger?.error({ event: 'request.failed', requestId, path: pathname, errorCode: error?.code, message: error?.message });
      if (!res.headersSent) {
        sendJson(res, 500, { error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' } });
      } else {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      logRequest(500);
    }
  };
}
