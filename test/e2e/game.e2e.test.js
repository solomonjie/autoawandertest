import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import {
  attachErrorCollectors,
  autoJumpToScore,
  createTestApp,
  ensureScreenshotDir,
  getJsonOk,
  postJson,
  readLeaderboardRows,
  seedEndedRound,
  startRound,
  takeScreenshot,
  waitFor,
} from './e2e-helpers.js';

let browser;

before(async () => {
  ensureScreenshotDir();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
});

after(async () => {
  if (browser) await browser.close();
});

test('E2E Chrome：初始页面、昵称校验（空/超长不创建对局、随机与 12 字符合法）', async () => {
  const testApp = await createTestApp();
  const context = await browser.newContext({ viewport: { width: 1000, height: 420 } });
  const page = await context.newPage();
  const errors = attachErrorCollectors(page);
  try {
    await page.goto(testApp.url, { waitUntil: 'load' });
    await page.waitForSelector('#entry-panel', { state: 'visible' });
    await waitFor(async () => (await readLeaderboardRows(page))[0]?.[0] === '暂无成绩，快来挑战吧！', { label: 'empty leaderboard row' });

    await page.click('#start-btn');
    assert.match(await page.textContent('#nickname-error'), /不能为空/);
    assert.equal((await getJsonOk(testApp.url, '/api/rounds')).items.length, 0);

    const tooLongNickname = '超过十二个字符的昵称测试呀';
    assert.equal(Array.from(tooLongNickname).length, 13);
    await page.fill('#nickname-input', tooLongNickname);
    await page.click('#start-btn');
    assert.match(await page.textContent('#nickname-error'), /不能超过 12 个字符/);
    assert.equal((await getJsonOk(testApp.url, '/api/rounds')).items.length, 0);

    await page.fill('#nickname-input', '     ');
    await page.click('#start-btn');
    assert.match(await page.textContent('#nickname-error'), /不能为空/);
    assert.equal((await getJsonOk(testApp.url, '/api/rounds')).items.length, 0);
    await takeScreenshot(page, 'entry-validation-error');

    for (let i = 0; i < 5; i += 1) {
      await page.click('#random-nickname-btn');
      const value = await page.inputValue('#nickname-input');
      const length = Array.from(value).length;
      assert.ok(length >= 1 && length <= 12, `random nickname invalid: ${value}`);
    }
    assert.equal((await getJsonOk(testApp.url, '/api/rounds')).items.length, 0);

    const twelve = '一二三四五六七八九十甲乙';
    assert.equal(Array.from(twelve).length, 12);
    const started = await startRound(page, twelve);
    const stored = await getJsonOk(testApp.url, `/api/rounds/${started.roundId}`);
    assert.equal(stored.round.nickname, twelve);
    assert.equal(stored.round.status, 'in_progress');
    await page.reload({ waitUntil: 'load' });
    await waitFor(async () => (await page.evaluate(() => window.__ebikeDebug.getState().phase)) === 'entry', { label: 'back to entry' });
    const aborted = await waitFor(async () => {
      const detail = await getJsonOk(testApp.url, `/api/rounds/${started.roundId}`);
      return detail.round.status === 'interrupted' ? detail : null;
    }, { label: '12-char round interrupted after reload' });
    assert.equal(aborted.round.nickname, twelve);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await testApp.cleanup();
  }
});

test('E2E Chrome：空格不滚动、Canvas 游戏循环、得分上报、碰撞结算一致、再来一次与 pagehide 中断', async () => {
  const testApp = await createTestApp();
  const context = await browser.newContext({ viewport: { width: 1000, height: 420 } });
  const page = await context.newPage();
  const errors = attachErrorCollectors(page);
  try {
    await page.goto(testApp.url, { waitUntil: 'load' });
    await page.waitForSelector('#entry-panel', { state: 'visible' });
    const scrollable = await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight);
    assert.equal(scrollable, true, '页面需可滚动才能验证空格不滚动');

    const started = await startRound(page, '  空格玩家  ');
    const roundId = started.roundId;
    assert.equal(started.nickname, '空格玩家');
    const createdDetail = await getJsonOk(testApp.url, `/api/rounds/${roundId}`);
    assert.equal(createdDetail.round.status, 'in_progress');
    assert.equal(createdDetail.round.nickname, '空格玩家');
    assert.deepEqual(createdDetail.scoreEvents, []);

    // Canvas 游戏循环：画面非空且随时间持续变化
    const blankCheck = await page.evaluate(() => {
      const canvas = document.getElementById('game-canvas');
      const ctx = canvas.getContext('2d');
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let opaque = 0;
      for (let i = 3; i < data.length; i += 4 * 101) {
        if (data[i] !== 0) opaque += 1;
      }
      return { opaque, width: canvas.width, height: canvas.height };
    });
    assert.equal(blankCheck.width, 960);
    assert.equal(blankCheck.height, 540);
    assert.ok(blankCheck.opaque > 100, `opaque samples ${blankCheck.opaque}`);
    const frame1 = await page.evaluate(() => document.getElementById('game-canvas').toDataURL());
    await page.waitForTimeout(260);
    const frame2 = await page.evaluate(() => document.getElementById('game-canvas').toDataURL());
    assert.notEqual(frame1, frame2, 'Canvas 画面应随游戏循环变化');

    // 空格不滚动页面并触发跳跃
    await page.locator('#game-canvas').click({ position: { x: 300, y: 100 } });
    await page.evaluate(() => window.scrollTo(0, 0));
    const scrollBefore = await page.evaluate(() => window.scrollY);
    const yBefore = await page.evaluate(() => window.__ebikeDebug.getState().player.y);
    await page.keyboard.down('Space');
    await page.waitForTimeout(70);
    const duringJump = await page.evaluate(() => ({
      scrollY: window.scrollY,
      scrollTop: document.documentElement.scrollTop,
      player: window.__ebikeDebug.getState().player,
    }));
    await page.keyboard.up('Space');
    assert.equal(scrollBefore, 0);
    assert.equal(duringJump.scrollY, 0, '空格不应滚动页面');
    assert.equal(duringJump.scrollTop, 0);
    assert.ok(duringJump.player.y < yBefore - 10, `expected jump, y ${yBefore} -> ${duringJump.player.y}`);
    assert.equal(duringJump.player.onGround, false);

    // 自动跳跃得分（实时分数与上报）
    const scoredState = await autoJumpToScore(page, 2);
    const scoreNow = scoredState.score;
    assert.ok(scoreNow >= 2, `score ${scoreNow}`);
    await page.waitForFunction((expected) => document.getElementById('score-display').textContent === String(expected), scoreNow, { timeout: 3000 });
    assert.equal(await page.textContent('#score-display'), String(scoreNow));
    await takeScreenshot(page, 'playing-with-score');
    const detailWhilePlaying = await waitFor(async () => {
      const detail = await getJsonOk(testApp.url, `/api/rounds/${roundId}`);
      return detail.scoreEvents.length >= scoreNow ? detail : null;
    }, { label: 'score events reported' });
    assert.deepEqual(detailWhilePlaying.scoreEvents.map((e) => e.seq), Array.from({ length: detailWhilePlaying.scoreEvents.length }, (_, i) => i + 1));
    assert.equal(detailWhilePlaying.round.status, 'in_progress');
    assert.equal(detailWhilePlaying.round.lastSeq, detailWhilePlaying.scoreEvents.length);

    // 停止操作，等待撞鹅结束
    await page.waitForFunction(() => window.__ebikeDebug.getState().phase === 'gameover', null, { timeout: 20000 });
    assert.equal(await page.isVisible('#gameover-panel'), true);
    assert.equal(await page.isVisible('#game-panel'), false);
    const displayedScoreBeforeSave = await page.textContent('#final-score-display');
    const displayedDurationBeforeSave = await page.textContent('#final-duration-display');
    const endedDetail = await waitFor(async () => {
      const detail = await getJsonOk(testApp.url, `/api/rounds/${roundId}`);
      return detail.round.status === 'ended' ? detail : null;
    }, { label: 'round ended on server' });
    await page.waitForFunction(
      ({ score, duration }) =>
        document.getElementById('final-score-display').textContent === score &&
        document.getElementById('final-duration-display').textContent === duration,
      { score: String(endedDetail.round.finalScore), duration: String(endedDetail.round.durationSeconds) },
      { timeout: 5000 }
    );
    const displayedScore = await page.textContent('#final-score-display');
    const displayedDuration = await page.textContent('#final-duration-display');
    assert.equal(displayedScore, String(endedDetail.round.finalScore));
    assert.equal(displayedDuration, String(endedDetail.round.durationSeconds));
    assert.ok(endedDetail.round.finalScore >= 2, `finalScore ${endedDetail.round.finalScore}`);
    assert.ok(endedDetail.round.durationSeconds >= 1, `durationSeconds ${endedDetail.round.durationSeconds}`);
    assert.ok(endedDetail.round.endedAt);
    const serverElapsedMs = Date.parse(endedDetail.round.endedAt) - Date.parse(endedDetail.round.startedAt);
    assert.ok(
      Math.abs(serverElapsedMs - endedDetail.round.durationSeconds * 1000) <= 2500,
      `durationSeconds ${endedDetail.round.durationSeconds} should match real elapsed ${serverElapsedMs}ms`
    );
    assert.equal(endedDetail.round.lastSeq, endedDetail.round.finalScore);
    assert.equal(endedDetail.scoreEvents.length, endedDetail.round.finalScore);
    assert.deepEqual(endedDetail.scoreEvents.map((e) => e.seq), Array.from({ length: endedDetail.round.finalScore }, (_, i) => i + 1));
    for (const event of endedDetail.scoreEvents) {
      assert.equal(event.scoreAfter, event.seq);
      assert.ok(!Number.isNaN(Date.parse(event.occurredAt)));
    }
    assert.ok(Number(displayedScoreBeforeSave) >= 2);
    assert.ok(displayedDurationBeforeSave.length > 0);
    await takeScreenshot(page, 'gameover-result');

    // 再来一次：创建独立新对局，旧对局保持不变
    const firstRoundSnapshot = endedDetail.round;
    await page.click('#restart-btn');
    await page.waitForFunction(
      (oldId) => {
        const state = window.__ebikeDebug.getState();
        return state.phase === 'playing' && state.roundId && state.roundId !== oldId;
      },
      roundId,
      { timeout: 10000 }
    );
    const secondState = await page.evaluate(() => window.__ebikeDebug.getState());
    const secondRoundId = secondState.roundId;
    assert.notEqual(secondRoundId, roundId);
    assert.equal(secondState.nickname, '空格玩家');
    const secondDetail = await getJsonOk(testApp.url, `/api/rounds/${secondRoundId}`);
    assert.equal(secondDetail.round.status, 'in_progress');
    assert.equal(secondDetail.round.nickname, '空格玩家');
    assert.deepEqual(secondDetail.scoreEvents, []);
    const firstAfterRestart = await getJsonOk(testApp.url, `/api/rounds/${roundId}`);
    assert.deepEqual(firstAfterRestart.round, firstRoundSnapshot);

    // 第二局得分后刷新页面：pagehide 触发中断上报，已上报得分保留且不计入排行榜
    const secondScored = await autoJumpToScore(page, 1);
    assert.ok(secondScored.score >= 1);
    const secondBeforeReload = await waitFor(async () => {
      const detail = await getJsonOk(testApp.url, `/api/rounds/${secondRoundId}`);
      return detail.scoreEvents.length >= 1 ? detail : null;
    }, { label: 'second round score reported' });
    assert.equal(secondBeforeReload.round.status, 'in_progress');
    const preservedEvents = secondBeforeReload.scoreEvents;

    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => window.__ebikeDebug && window.__ebikeDebug.getState().phase === 'entry', null, { timeout: 10000 });
    const interruptedDetail = await waitFor(async () => {
      const detail = await getJsonOk(testApp.url, `/api/rounds/${secondRoundId}`);
      return detail.round.status === 'interrupted' ? detail : null;
    }, { timeoutMs: 8000, label: 'interrupted after reload' });
    assert.equal(interruptedDetail.round.finalScore, null);
    assert.equal(interruptedDetail.round.durationSeconds, null);
    assert.ok(Number.isFinite(Date.parse(interruptedDetail.round.endedAt)));
    assert.deepEqual(interruptedDetail.scoreEvents, preservedEvents);
    assert.equal(interruptedDetail.round.lastSeq, preservedEvents.length);

    // 排行榜：中断对局不覆盖/不进入；刷新前后与接口一致
    const leaderboard = await getJsonOk(testApp.url, '/api/leaderboard');
    const playerEntries = leaderboard.items.filter((item) => item.nickname === '空格玩家');
    assert.equal(playerEntries.length, 1);
    assert.equal(playerEntries[0].highestScore, firstRoundSnapshot.finalScore);
    assert.equal(playerEntries[0].achievedAt, firstRoundSnapshot.endedAt);
    assert.equal(leaderboard.items.some((item) => item.nickname === '空格玩家' && item.highestScore !== firstRoundSnapshot.finalScore), false);

    await waitFor(async () => {
      const rows = await readLeaderboardRows(page);
      return rows.length === leaderboard.items.length && rows.every((cells) => cells.length === 4);
    }, { label: 'leaderboard rendered after reload' });
    const rowsAfterReload = await readLeaderboardRows(page);
    assert.deepEqual(
      rowsAfterReload.map((cells) => [cells[0], cells[1], cells[2]]),
      leaderboard.items.map((item) => [String(item.rank), item.nickname, String(item.highestScore)])
    );
    await page.click('#leaderboard-refresh-btn');
    await page.waitForTimeout(200);
    const rowsAfterRefresh = await readLeaderboardRows(page);
    assert.deepEqual(rowsAfterRefresh, rowsAfterReload);
    const leaderboardAgain = await getJsonOk(testApp.url, '/api/leaderboard');
    assert.deepEqual(leaderboardAgain.items, leaderboard.items);
    await takeScreenshot(page, 'leaderboard-after-restart-interrupt');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await testApp.cleanup();
  }
});

test('E2E Chrome：服务器不可达时结算有界重试，超限后提示"成绩保存失败"且后台请求停止（#10）', async () => {
  const testApp = await createTestApp();
  const context = await browser.newContext({ viewport: { width: 1000, height: 420 } });
  const page = await context.newPage();
  // 被中断的 finish 请求会产生预期的控制台资源错误，这里只收集未捕获异常
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(`pageerror: ${error.message}`));
  try {
    let finishRequests = 0;
    await page.route('**/api/rounds/*/finish', async (route) => {
      finishRequests += 1;
      await route.abort('failed');
    });
    await page.goto(testApp.url, { waitUntil: 'load' });
    await page.waitForSelector('#entry-panel', { state: 'visible' });

    const started = await startRound(page, '断网玩家');
    const roundId = started.roundId;
    assert.equal(await page.isVisible('#gameover-status'), false);

    // 不操作等待撞鹅结束：得分照常上报，仅 finish 不可达
    await page.waitForFunction(() => window.__ebikeDebug.getState().phase === 'gameover', null, { timeout: 20000 });
    const localScore = await page.textContent('#final-score-display');
    assert.equal(await page.isVisible('#gameover-status'), false, '应先有界重试，而非立即提示失败');

    // 默认 6 次尝试（退避 200/400/800/1600/2000 ≈ 5s）后 reject，由 UI 展示失败提示
    await page.waitForFunction(
      () => !document.getElementById('gameover-status').hidden && /成绩保存失败/.test(document.getElementById('gameover-status').textContent),
      null,
      { timeout: 15000 }
    );
    assert.equal(finishRequests, 6, `finish 请求次数 ${finishRequests}`);
    assert.equal(await page.textContent('#final-score-display'), localScore, '本地成绩仍显示');
    await takeScreenshot(page, 'gameover-finish-unreachable');

    // 超限后后台不再发 finish 请求；服务端从未收到结算，对局保持 in_progress
    await page.waitForTimeout(2500);
    assert.equal(finishRequests, 6, `超限后仍有 finish 请求：${finishRequests}`);
    const detail = await getJsonOk(testApp.url, `/api/rounds/${roundId}`);
    assert.equal(detail.round.status, 'in_progress');

    // 再来一次不受影响：服务端可达时正常开局，旧对局的失败结算不再重试
    await page.click('#restart-btn');
    await page.waitForFunction(
      (oldId) => {
        const state = window.__ebikeDebug.getState();
        return state.phase === 'playing' && state.roundId && state.roundId !== oldId;
      },
      roundId,
      { timeout: 10000 }
    );
    assert.equal(finishRequests, 6);
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
    await testApp.cleanup();
  }
});

test('E2E Chrome：多段跳全流程——地面起跳、空中连跳至上限、段数用尽无效、落地重置与提示文案', async () => {
  const testApp = await createTestApp();
  const context = await browser.newContext({ viewport: { width: 1000, height: 420 } });
  const page = await context.newPage();
  const errors = attachErrorCollectors(page);
  try {
    await page.goto(testApp.url, { waitUntil: 'load' });
    await page.waitForSelector('#entry-panel', { state: 'visible' });

    const started = await startRound(page, '连跳玩家');
    assert.equal(started.phase, 'playing');
    // 初始可观测状态：onGround=true、jumpsUsed=0（FR-9）
    assert.equal(started.player.onGround, true);
    assert.equal(started.player.jumpsUsed, 0);

    // 提示文案说明连跳玩法（拆解项 2 文案，未新增 DOM 元素）
    const hint = await page.textContent('#game-panel .hint');
    assert.match(hint, /连跳/);
    assert.match(hint, /默认最多 3 段/);

    await page.locator('#game-canvas').click({ position: { x: 300, y: 100 } });

    // 第 1 段：地面起跳
    await page.keyboard.press('Space');
    const afterJump1 = await page.evaluate(() => window.__ebikeDebug.getState().player);
    assert.equal(afterJump1.onGround, false);
    assert.equal(afterJump1.jumpsUsed, 1);
    assert.ok(afterJump1.vy < 0, `vy after jump1 ${afterJump1.vy}`);

    // 第 2、3 段：空中连跳，每次力度相同（vy 重新置为负的起跳速度）
    for (const expectedJumps of [2, 3]) {
      await page.keyboard.press('Space');
      const player = await page.evaluate(() => window.__ebikeDebug.getState().player);
      assert.equal(player.jumpsUsed, expectedJumps, `jumpsUsed after ${expectedJumps}th jump`);
      assert.equal(player.onGround, false);
      assert.ok(player.vy < 0, `vy after ${expectedJumps}th jump ${player.vy}`);
    }

    // 第 4 次：段数用尽，按键无效——jumpsUsed 保持 3，vy 未被重置
    // （空中无跳跃时 vy 受重力从 -760 单调回升，若第 4 段生效会被重置为 -760）
    const beforeExhausted = await page.evaluate(() => window.__ebikeDebug.getState().player);
    await page.keyboard.press('Space');
    const afterExhausted = await page.evaluate(() => window.__ebikeDebug.getState().player);
    assert.equal(afterExhausted.jumpsUsed, 3, '第 4 次按键不应新增跳跃段数');
    assert.equal(afterExhausted.onGround, false);
    assert.ok(afterExhausted.vy >= beforeExhausted.vy, `vy should not reset on exhausted press: ${beforeExhausted.vy} -> ${afterExhausted.vy}`);

    // 落地重置：onGround=true、vy=0、jumpsUsed=0
    await page.waitForFunction(
      () => {
        const player = window.__ebikeDebug.getState().player;
        return player.onGround === true && player.vy === 0 && player.jumpsUsed === 0;
      },
      null,
      { timeout: 5000 }
    );
    const landed = await page.evaluate(() => window.__ebikeDebug.getState().player);
    assert.equal(landed.onGround, true);
    assert.equal(landed.vy, 0);
    assert.equal(landed.jumpsUsed, 0);

    // 落地后可重新起跳（新腾空周期第 1 段）
    await page.keyboard.press('Space');
    const afterReland = await page.evaluate(() => window.__ebikeDebug.getState().player);
    assert.equal(afterReland.onGround, false);
    assert.equal(afterReland.jumpsUsed, 1);
    assert.ok(afterReland.vy < 0, `vy after reland jump ${afterReland.vy}`);
    await takeScreenshot(page, 'multi-jump-reland');

    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await testApp.cleanup();
  }
});

test('E2E Chrome：排行榜 Top 10 聚合、同名合并、跨刷新一致与 XSS 昵称纯文本渲染', async () => {
  const testApp = await createTestApp();
  const context = await browser.newContext({ viewport: { width: 1000, height: 900 } });
  const page = await context.newPage();
  const errors = attachErrorCollectors(page);
  try {
    const xssNickname = '<img src=x>';
    assert.ok(Array.from(xssNickname).length <= 12);
    await seedEndedRound(testApp.url, 'P10', 10);
    const mergedLow = await seedEndedRound(testApp.url, '榜甲', 4);
    await seedEndedRound(testApp.url, 'P09', 9);
    const mergedHigh = await seedEndedRound(testApp.url, '榜甲', 8);
    await seedEndedRound(testApp.url, 'P07', 7);
    await seedEndedRound(testApp.url, 'P06', 6);
    await seedEndedRound(testApp.url, 'P05', 5);
    const xssRound = await seedEndedRound(testApp.url, xssNickname, 4);
    await seedEndedRound(testApp.url, 'P03', 3);
    await seedEndedRound(testApp.url, 'P02', 2);
    await seedEndedRound(testApp.url, 'P01', 1);
    // 未结束与中断对局不应进入排行榜
    const inProgress = await postJson(testApp.url, '/api/rounds', { nickname: '进行中玩家' });
    assert.equal(inProgress.status, 201);
    const interrupted = await postJson(testApp.url, '/api/rounds', { nickname: '中断玩家' });
    assert.equal(interrupted.status, 201);
    assert.equal((await postJson(testApp.url, `/api/rounds/${interrupted.json.roundId}/abort`)).status, 204);
    assert.ok(mergedLow.endedAt < mergedHigh.endedAt);

    const leaderboard = await getJsonOk(testApp.url, '/api/leaderboard');
    assert.equal(leaderboard.items.length, 10);
    assert.deepEqual(
      leaderboard.items.map((item) => [item.rank, item.nickname, item.highestScore]),
      [
        [1, 'P10', 10],
        [2, 'P09', 9],
        [3, '榜甲', 8],
        [4, 'P07', 7],
        [5, 'P06', 6],
        [6, 'P05', 5],
        [7, xssNickname, 4],
        [8, 'P03', 3],
        [9, 'P02', 2],
        [10, 'P01', 1],
      ]
    );
    const merged = leaderboard.items.find((item) => item.nickname === '榜甲');
    assert.equal(merged.achievedAt, mergedHigh.endedAt);
    assert.equal(leaderboard.items.find((item) => item.nickname === xssNickname).achievedAt, xssRound.endedAt);
    assert.equal(leaderboard.items.some((item) => item.nickname === '进行中玩家' || item.nickname === '中断玩家'), false);

    await page.goto(testApp.url, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelectorAll('#leaderboard-body tr').length === 10, null, { timeout: 10000 });
    const rows = await readLeaderboardRows(page);
    assert.equal(rows.length, 10);
    rows.forEach((cells, index) => {
      assert.equal(cells.length, 4);
      assert.equal(cells[0], String(leaderboard.items[index].rank));
      assert.equal(cells[1], leaderboard.items[index].nickname);
      assert.equal(cells[2], String(leaderboard.items[index].highestScore));
      assert.ok(cells[3].length > 0);
    });
    assert.equal(rows.filter((cells) => cells[1] === '榜甲').length, 1);
    const xssRowIndex = rows.findIndex((cells) => cells[1] === xssNickname);
    assert.equal(xssRowIndex, 6);
    assert.equal(rows[xssRowIndex][2], '4');
    const xssCheck = await page.evaluate((index) => {
      const row = document.getElementById('leaderboard-body').children[index];
      const nicknameCell = row.children[1];
      return {
        injectedImages: document.querySelectorAll('#leaderboard-body img').length,
        childElementsInNicknameCell: nicknameCell.children.length,
        text: nicknameCell.textContent,
        xssFlag: typeof window.__xss,
      };
    }, xssRowIndex);
    assert.equal(xssCheck.injectedImages, 0);
    assert.equal(xssCheck.childElementsInNicknameCell, 0);
    assert.equal(xssCheck.text, xssNickname);
    assert.equal(xssCheck.xssFlag, 'undefined');
    await takeScreenshot(page, 'leaderboard-top10-xss');

    // 刷新页面后保持一致
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelectorAll('#leaderboard-body tr').length === 10, null, { timeout: 10000 });
    const rowsAfterReload = await readLeaderboardRows(page);
    assert.deepEqual(rowsAfterReload, rows);

    // 手动刷新按钮后仍一致
    await page.click('#leaderboard-refresh-btn');
    await page.waitForTimeout(200);
    assert.deepEqual(await readLeaderboardRows(page), rows);
    const leaderboardAgain = await getJsonOk(testApp.url, '/api/leaderboard');
    assert.deepEqual(leaderboardAgain.items, leaderboard.items);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await testApp.cleanup();
  }
});
