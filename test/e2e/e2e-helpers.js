import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_GAME_CONFIG, computeSpeed } from '../../public/js/game-config.js';
import { createApp } from '../../src/server/server.js';

export const silentLogger = { info() {}, warn() {}, error() {} };

export const screenshotDir = process.env.E2E_ARTIFACT_DIR
  ? path.resolve(process.env.E2E_ARTIFACT_DIR)
  : path.resolve('test-results/e2e');

export function ensureScreenshotDir() {
  fs.mkdirSync(screenshotDir, { recursive: true });
}

export async function takeScreenshot(page, name) {
  ensureScreenshotDir();
  const file = path.join(screenshotDir, `${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  return file;
}

export async function createTestApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ebg-e2e-'));
  const app = createApp({ port: 0, dbPath: path.join(dir, 'app.db') }, { logger: silentLogger });
  const { url } = await app.listen();
  return {
    app,
    url,
    dir,
    async cleanup() {
      await app.close();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
}

export async function getJson(baseUrl, pathname) {
  const response = await fetch(`${baseUrl}${pathname}`);
  const body = await response.json().catch(() => null);
  return { status: response.status, json: body };
}

export async function getJsonOk(baseUrl, pathname, status = 200) {
  const result = await getJson(baseUrl, pathname);
  assert.equal(result.status, status, `${pathname} -> ${result.status}`);
  return result.json;
}

export async function postJson(baseUrl, pathname, body) {
  const init = { method: 'POST', headers: {} };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`${baseUrl}${pathname}`, init);
  const text = await response.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: response.status, json, text };
}

export async function waitFor(check, { timeoutMs = 10000, intervalMs = 25, label = 'condition' } = {}) {
  const started = Date.now();
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

export function attachErrorCollectors(page) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console.error: ${message.text()}`);
  });
  return errors;
}

export async function startRound(page, nickname) {
  await page.fill('#nickname-input', nickname);
  await page.click('#start-btn');
  await page.waitForFunction(() => window.__ebikeDebug && window.__ebikeDebug.getState().phase === 'playing', null, { timeout: 10000 });
  return page.evaluate(() => window.__ebikeDebug.getState());
}

export async function autoJumpToScore(page, targetScore, timeoutMs = 45000) {
  const started = Date.now();
  for (;;) {
    const state = await page.evaluate(() => window.__ebikeDebug.getState());
    if (state.phase !== 'playing' || state.score >= targetScore) return state;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`autoJumpToScore timed out at score ${state.score}, target ${targetScore}`);
    }
    const player = state.player;
    const speed = computeSpeed(state.score, DEFAULT_GAME_CONFIG);
    const minJumpX = player ? player.x + player.width + Math.ceil(0.1 * speed) : 0;
    const threat = player
      ? state.geese.find((goose) => !goose.passed && goose.x >= minJumpX && goose.x <= minJumpX + 30)
      : null;
    if (threat && player.onGround) {
      await page.keyboard.press('Space');
      await page.waitForTimeout(20);
    } else {
      await page.waitForTimeout(15);
    }
  }
}

export async function readLeaderboardRows(page) {
  return page.$$eval('#leaderboard-body tr', (rows) =>
    rows.map((row) => Array.from(row.children).map((cell) => cell.textContent))
  );
}

export async function seedEndedRound(baseUrl, nickname, score) {
  const created = await postJson(baseUrl, '/api/rounds', { nickname });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const roundId = created.json.roundId;
  const pendingEvents = [];
  for (let seq = 1; seq <= score; seq += 1) {
    pendingEvents.push({ seq, scoreAfter: seq, occurredAt: new Date().toISOString() });
  }
  await new Promise((resolve) => setTimeout(resolve, 12));
  const finished = await postJson(baseUrl, `/api/rounds/${roundId}/finish`, {
    finalScore: score,
    durationMs: 0,
    pendingEvents,
  });
  assert.equal(finished.status, 200, JSON.stringify(finished.json));
  return {
    roundId,
    endedAt: finished.json.endedAt,
    finalScore: finished.json.finalScore,
    durationSeconds: finished.json.durationSeconds,
  };
}
