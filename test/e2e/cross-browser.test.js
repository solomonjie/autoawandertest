import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import {
  attachErrorCollectors,
  autoJumpToScore,
  createTestApp,
  ensureScreenshotDir,
  getJsonOk,
  startRound,
  takeScreenshot,
  waitFor,
} from './e2e-helpers.js';

let browser;

before(async () => {
  ensureScreenshotDir();
  browser = await chromium.launch({ channel: 'msedge', headless: true });
});

after(async () => {
  if (browser) await browser.close();
});

test('E2E Edge：开局、Canvas 循环、空格不滚动、撤防后 pagehide 中断上报', async () => {
  const testApp = await createTestApp();
  const context = await browser.newContext({ viewport: { width: 1000, height: 420 } });
  const page = await context.newPage();
  const errors = attachErrorCollectors(page);
  try {
    await page.goto(testApp.url, { waitUntil: 'load' });
    await page.waitForSelector('#entry-panel', { state: 'visible' });
    const scrollable = await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight);
    assert.equal(scrollable, true);

    const started = await startRound(page, '边缘玩家');
    const roundId = started.roundId;
    assert.equal(started.nickname, '边缘玩家');
    const created = await getJsonOk(testApp.url, `/api/rounds/${roundId}`);
    assert.equal(created.round.status, 'in_progress');

    const frame1 = await page.evaluate(() => document.getElementById('game-canvas').toDataURL());
    await page.waitForTimeout(260);
    const frame2 = await page.evaluate(() => document.getElementById('game-canvas').toDataURL());
    assert.notEqual(frame1, frame2);

    await page.locator('#game-canvas').click({ position: { x: 300, y: 100 } });
    await page.evaluate(() => window.scrollTo(0, 0));
    const yBefore = await page.evaluate(() => window.__ebikeDebug.getState().player.y);
    await page.keyboard.down('Space');
    await page.waitForTimeout(70);
    const during = await page.evaluate(() => ({
      scrollY: window.scrollY,
      y: window.__ebikeDebug.getState().player.y,
    }));
    await page.keyboard.up('Space');
    assert.equal(during.scrollY, 0, 'Edge 下空格不应滚动页面');
    assert.ok(during.y < yBefore - 10, `Edge jump y ${yBefore} -> ${during.y}`);

    const scored = await autoJumpToScore(page, 1);
    assert.ok(scored.score >= 1);
    await waitFor(async () => {
      const detail = await getJsonOk(testApp.url, `/api/rounds/${roundId}`);
      return detail.scoreEvents.length >= 1;
    }, { label: 'Edge score reported' });
    const beforeReload = await getJsonOk(testApp.url, `/api/rounds/${roundId}`);
    await takeScreenshot(page, 'edge-playing');

    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => window.__ebikeDebug && window.__ebikeDebug.getState().phase === 'entry', null, { timeout: 10000 });
    const interrupted = await waitFor(async () => {
      const detail = await getJsonOk(testApp.url, `/api/rounds/${roundId}`);
      return detail.round.status === 'interrupted' ? detail : null;
    }, { timeoutMs: 8000, label: 'Edge round interrupted after reload' });
    assert.equal(interrupted.round.finalScore, null);
    assert.equal(interrupted.round.durationSeconds, null);
    assert.ok(interrupted.round.endedAt);
    assert.deepEqual(interrupted.scoreEvents, beforeReload.scoreEvents);
    assert.ok(interrupted.scoreEvents.length >= 1);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await testApp.cleanup();
  }
});
