import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../../src/server/server.js';

const silentLogger = { info() {}, warn() {}, error() {} };

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function startApp({ dbDir, clock }) {
  const app = createApp(
    { port: 0, dbPath: path.join(dbDir, 'app.db'), durationToleranceMs: 2000 },
    { logger: silentLogger, ...(clock ? { clock } : {}) }
  );
  const { url } = await app.listen();
  return { app, url };
}

function makeRequester(baseUrl) {
  return async function req(pathname, { method = 'GET', body, headers = {} } = {}) {
    const init = { method, headers: { ...headers } };
    if (body !== undefined) {
      if (typeof body === 'string') {
        init.body = body;
      } else {
        init.body = JSON.stringify(body);
        if (!init.headers['Content-Type']) init.headers['Content-Type'] = 'application/json';
      }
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
    return { status: response.status, json, text, headers: response.headers };
  };
}

test('API 集成：健康检查、静态资源、安全响应头、路由与错误封装', async () => {
  const dir = makeTempDir('ebg-api-');
  const { app, url } = await startApp({ dbDir: dir });
  const req = makeRequester(url);
  try {
    const health = await req('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.status, 'ok');
    assert.equal(health.json.schemaVersion, 1);
    assert.ok(Number.isFinite(Date.parse(health.json.time)));
    assert.match(health.headers.get('content-type'), /application\/json/);
    const csp = health.headers.get('content-security-policy');
    assert.ok(csp.includes("default-src 'self'"));
    assert.ok(csp.includes("script-src 'self'"));
    assert.ok(csp.includes("object-src 'none'"));
    assert.ok(csp.includes("frame-ancestors 'none'"));
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('referrer-policy'), 'no-referrer');

    const index = await req('/');
    assert.equal(index.status, 200);
    assert.match(index.headers.get('content-type'), /text\/html/);
    assert.ok(index.text.includes('电瓶车躲大鹅'));
    assert.ok(index.headers.get('content-security-policy').includes("default-src 'self'"));
    const css = await req('/styles.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);
    const js = await req('/js/app.js');
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);

    assert.equal((await req('/api/unknown')).status, 404);
    assert.equal((await req('/api/unknown')).json.error.code, 'NOT_FOUND');
    const badMethod = await req('/api/health', { method: 'POST' });
    assert.equal(badMethod.status, 405);
    assert.equal(badMethod.json.error.code, 'METHOD_NOT_ALLOWED');
    assert.equal(badMethod.headers.get('allow'), 'GET');
    const badAction = await req('/api/rounds/some-id/scores', { method: 'GET' });
    assert.equal(badAction.status, 405);
    assert.equal(badAction.headers.get('allow'), 'POST');
    const badRoundMethod = await req('/api/rounds/some-id', { method: 'DELETE' });
    assert.equal(badRoundMethod.status, 405);
    assert.equal((await req('/api/rounds/missing-id')).json.error.code, 'ROUND_NOT_FOUND');

    const traversal = await req('/%2e%2e%2fpackage.json');
    assert.equal(traversal.status, 404);
    const traversal2 = await req('/js/..%2f..%2fpackage.json');
    assert.equal(traversal2.status, 404);
    assert.equal((await req('/package.json')).status, 404);
    assert.equal((await req('/js/missing.js')).status, 404);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('API 集成：开局校验、得分幂等/冲突/终态与结算流程', async () => {
  const dir = makeTempDir('ebg-api2-');
  let nowMs = Date.parse('2026-12-15T10:00:00.000Z');
  const clock = () => new Date(nowMs);
  const advance = (ms) => {
    nowMs += ms;
  };
  const { app, url } = await startApp({ dbDir: dir, clock });
  const req = makeRequester(url);
  const iso = () => new Date(nowMs).toISOString();
  try {
    // 开局校验
    const created = await req('/api/rounds', { method: 'POST', body: { nickname: '  小明  ' } });
    assert.equal(created.status, 201);
    assert.equal(created.json.nickname, '小明');
    assert.equal(created.json.status, 'in_progress');
    assert.equal(created.json.score, 0);
    assert.equal(created.json.startedAt, '2026-12-15T10:00:00.000Z');
    const roundId = created.json.roundId;

    for (const badNickname of ['', '   ', 'a'.repeat(13), 123, null]) {
      const bad = await req('/api/rounds', { method: 'POST', body: { nickname: badNickname } });
      assert.equal(bad.status, 400);
      assert.equal(bad.json.error.code, 'INVALID_NICKNAME');
    }
    const missingNickname = await req('/api/rounds', { method: 'POST', body: {} });
    assert.equal(missingNickname.status, 400);
    assert.equal(missingNickname.json.error.code, 'INVALID_NICKNAME');

    const ok12 = await req('/api/rounds', { method: 'POST', body: { nickname: 'a'.repeat(12) } });
    assert.equal(ok12.status, 201);
    const okEmoji = await req('/api/rounds', { method: 'POST', body: { nickname: '😀'.repeat(12) } });
    assert.equal(okEmoji.status, 201);

    const wrongType = await req('/api/rounds', { method: 'POST', body: '{"nickname":"x"}', headers: { 'Content-Type': 'text/plain' } });
    assert.equal(wrongType.status, 415);
    assert.equal(wrongType.json.error.code, 'UNSUPPORTED_MEDIA_TYPE');
    const malformed = await req('/api/rounds', { method: 'POST', body: '{bad', headers: { 'Content-Type': 'application/json' } });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.json.error.code, 'INVALID_PAYLOAD');
    const arrayBody = await req('/api/rounds', { method: 'POST', body: '[]', headers: { 'Content-Type': 'application/json' } });
    assert.equal(arrayBody.status, 400);
    assert.equal(arrayBody.json.error.code, 'INVALID_PAYLOAD');
    const tooLarge = await req('/api/rounds', { method: 'POST', body: { nickname: 'a'.repeat(70000) } });
    assert.equal(tooLarge.status, 413);
    assert.equal(tooLarge.json.error.code, 'PAYLOAD_TOO_LARGE');

    // 得分事件：顺序、幂等、冲突、校验
    assert.equal((await req(`/api/rounds/missing/scores`, { method: 'POST', body: { seq: 1, scoreAfter: 1, occurredAt: iso() } })).status, 404);
    assert.equal((await req(`/api/rounds/${roundId}/scores`, { method: 'POST', body: { seq: 2, scoreAfter: 2, occurredAt: iso() } })).json.error.code, 'SEQ_OUT_OF_ORDER');
    assert.equal((await req(`/api/rounds/${roundId}/scores`, { method: 'POST', body: { seq: 1, scoreAfter: 2, occurredAt: iso() } })).status, 422);
    assert.equal((await req(`/api/rounds/${roundId}/scores`, { method: 'POST', body: { seq: 1, scoreAfter: 2, occurredAt: iso() } })).json.error.code, 'SCORE_MISMATCH');
    assert.equal((await req(`/api/rounds/${roundId}/scores`, { method: 'POST', body: { seq: 0, scoreAfter: 0, occurredAt: iso() } })).status, 400);
    assert.equal((await req(`/api/rounds/${roundId}/scores`, { method: 'POST', body: { seq: 1, scoreAfter: 1, occurredAt: 'yesterday' } })).status, 400);

    advance(100);
    const score1 = await req(`/api/rounds/${roundId}/scores`, { method: 'POST', body: { seq: 1, scoreAfter: 1, occurredAt: iso() } });
    assert.equal(score1.status, 201);
    assert.equal(score1.json.seq, 1);
    assert.equal(score1.json.scoreAfter, 1);
    assert.equal(score1.json.recordedAt, '2026-12-15T10:00:00.100Z');

    advance(100);
    const replay = await req(`/api/rounds/${roundId}/scores`, { method: 'POST', body: { seq: 1, scoreAfter: 1, occurredAt: '2026-12-15T09:59:59.000Z' } });
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.json, score1.json);

    const conflict = await req(`/api/rounds/${roundId}/scores`, { method: 'POST', body: { seq: 1, scoreAfter: 2, occurredAt: iso() } });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.error.code, 'SEQ_CONFLICT');

    // 结算：补传 pendingEvents 与时长换算
    advance(8321);
    const finish = await req(`/api/rounds/${roundId}/finish`, {
      method: 'POST',
      body: {
        finalScore: 3,
        durationMs: 8321,
        pendingEvents: [
          { seq: 1, scoreAfter: 1, occurredAt: iso() },
          { seq: 2, scoreAfter: 2, occurredAt: iso() },
          { seq: 3, scoreAfter: 3, occurredAt: iso() },
        ],
      },
    });
    assert.equal(finish.status, 200);
    assert.deepEqual(finish.json, {
      roundId,
      status: 'ended',
      finalScore: 3,
      durationSeconds: 8,
      startedAt: '2026-12-15T10:00:00.000Z',
      endedAt: '2026-12-15T10:00:08.521Z',
    });

    const detail = await req(`/api/rounds/${roundId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.json.round.status, 'ended');
    assert.equal(detail.json.round.finalScore, 3);
    assert.equal(detail.json.round.durationSeconds, 8);
    assert.equal(detail.json.round.endedAt, '2026-12-15T10:00:08.521Z');
    assert.equal(detail.json.round.lastSeq, 3);
    assert.deepEqual(detail.json.scoreEvents.map((e) => [e.seq, e.scoreAfter]), [[1, 1], [2, 2], [3, 3]]);

    // 终态保护与重复结算
    const finishReplay = await req(`/api/rounds/${roundId}/finish`, { method: 'POST', body: { finalScore: 3, durationMs: 8324 } });
    assert.equal(finishReplay.status, 200);
    assert.deepEqual(finishReplay.json, finish.json);
    const finishConflict = await req(`/api/rounds/${roundId}/finish`, { method: 'POST', body: { finalScore: 4, durationMs: 8321 } });
    assert.equal(finishConflict.status, 409);
    assert.equal(finishConflict.json.error.code, 'FINISH_CONFLICT');
    const scoreAfterEnd = await req(`/api/rounds/${roundId}/scores`, { method: 'POST', body: { seq: 4, scoreAfter: 4, occurredAt: iso() } });
    assert.equal(scoreAfterEnd.status, 409);
    assert.equal(scoreAfterEnd.json.error.code, 'ROUND_TERMINAL');
    const abortAfterEnd = await req(`/api/rounds/${roundId}/abort`, { method: 'POST' });
    assert.equal(abortAfterEnd.status, 204);
    assert.equal((await req(`/api/rounds/${roundId}`)).json.round.status, 'ended');
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('API 集成：中断上报、进行中刷新与终态约束', async () => {
  const dir = makeTempDir('ebg-api3-');
  let nowMs = Date.parse('2026-12-15T10:00:00.000Z');
  const clock = () => new Date(nowMs);
  const { app, url } = await startApp({ dbDir: dir, clock });
  const req = makeRequester(url);
  try {
    const created = await req('/api/rounds', { method: 'POST', body: { nickname: '中断测试' } });
    const roundId = created.json.roundId;
    const occurredAt = new Date(nowMs).toISOString();
    assert.equal((await req(`/api/rounds/${roundId}/scores`, { method: 'POST', body: { seq: 1, scoreAfter: 1, occurredAt } })).status, 201);
    assert.equal((await req(`/api/rounds/${roundId}/scores`, { method: 'POST', body: { seq: 2, scoreAfter: 2, occurredAt } })).status, 201);

    nowMs += 1500;
    const abort = await req(`/api/rounds/${roundId}/abort`, { method: 'POST' });
    assert.equal(abort.status, 204);
    assert.equal(abort.text, '');

    const detail = await req(`/api/rounds/${roundId}`);
    assert.equal(detail.json.round.status, 'interrupted');
    assert.equal(detail.json.round.endedAt, '2026-12-15T10:00:01.500Z');
    assert.equal(detail.json.round.finalScore, null);
    assert.equal(detail.json.round.durationSeconds, null);
    assert.equal(detail.json.round.lastSeq, 2);
    assert.deepEqual(detail.json.scoreEvents.map((e) => e.seq), [1, 2]);

    nowMs += 500;
    const abortAgain = await req(`/api/rounds/${roundId}/abort`, { method: 'POST', body: 'beacon-body', headers: { 'Content-Type': 'text/plain' } });
    assert.equal(abortAgain.status, 204);
    assert.equal((await req(`/api/rounds/${roundId}`)).json.round.endedAt, '2026-12-15T10:00:01.500Z');

    const finishInterrupted = await req(`/api/rounds/${roundId}/finish`, { method: 'POST', body: { finalScore: 2, durationMs: 1000 } });
    assert.equal(finishInterrupted.status, 409);
    assert.equal(finishInterrupted.json.error.code, 'ROUND_TERMINAL');
    const scoreInterrupted = await req(`/api/rounds/${roundId}/scores`, { method: 'POST', body: { seq: 3, scoreAfter: 3, occurredAt } });
    assert.equal(scoreInterrupted.status, 409);
    assert.equal(scoreInterrupted.json.error.code, 'ROUND_TERMINAL');
    assert.equal((await req('/api/rounds/missing/abort', { method: 'POST' })).status, 404);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('API 集成：结算 422 校验（pendingEvents、finalScore、durationMs 边界）', async () => {
  const dir = makeTempDir('ebg-api4-');
  let nowMs = Date.parse('2026-12-15T10:00:00.000Z');
  const clock = () => new Date(nowMs);
  const { app, url } = await startApp({ dbDir: dir, clock });
  const req = makeRequester(url);
  try {
    const created = await req('/api/rounds', { method: 'POST', body: { nickname: '校验玩家' } });
    const roundId = created.json.roundId;
    const occurredAt = '2026-12-15T10:00:00.000Z';

    const pendingInvalid = await req(`/api/rounds/${roundId}/finish`, {
      method: 'POST',
      body: { finalScore: 2, durationMs: 100, pendingEvents: [{ seq: 2, scoreAfter: 2, occurredAt }] },
    });
    assert.equal(pendingInvalid.status, 422);
    assert.equal(pendingInvalid.json.error.code, 'PENDING_EVENTS_INVALID');

    const mismatch = await req(`/api/rounds/${roundId}/finish`, { method: 'POST', body: { finalScore: 1, durationMs: 100 } });
    assert.equal(mismatch.status, 422);
    assert.equal(mismatch.json.error.code, 'SCORE_MISMATCH');

    const negative = await req(`/api/rounds/${roundId}/finish`, { method: 'POST', body: { finalScore: 0, durationMs: -1 } });
    assert.equal(negative.status, 422);
    assert.equal(negative.json.error.code, 'DURATION_OUT_OF_RANGE');

    nowMs += 1000;
    const tooLong = await req(`/api/rounds/${roundId}/finish`, { method: 'POST', body: { finalScore: 0, durationMs: 3001 } });
    assert.equal(tooLong.status, 422);
    assert.equal(tooLong.json.error.code, 'DURATION_OUT_OF_RANGE');

    const invalidPayload = await req(`/api/rounds/${roundId}/finish`, { method: 'POST', body: { finalScore: -1, durationMs: 0 } });
    assert.equal(invalidPayload.status, 400);
    assert.equal(invalidPayload.json.error.code, 'INVALID_PAYLOAD');

    const unchanged = await req(`/api/rounds/${roundId}`);
    assert.equal(unchanged.json.round.status, 'in_progress');
    assert.equal(unchanged.json.round.lastSeq, 0);
    assert.equal(unchanged.json.scoreEvents.length, 0);

    const boundary = await req(`/api/rounds/${roundId}/finish`, { method: 'POST', body: { finalScore: 0, durationMs: 3000 } });
    assert.equal(boundary.status, 200);
    assert.equal(boundary.json.durationSeconds, 3);
    assert.equal((await req('/api/rounds/missing/finish', { method: 'POST', body: { finalScore: 0, durationMs: 0 } })).status, 404);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('API 集成：只读查验列表过滤、游标分页与非法查询', async () => {
  const dir = makeTempDir('ebg-api5-');
  let nowMs = Date.parse('2026-12-15T10:00:00.000Z');
  const clock = () => new Date(nowMs);
  const { app, url } = await startApp({ dbDir: dir, clock });
  const req = makeRequester(url);
  try {
    const createdIds = [];
    for (let i = 0; i < 5; i += 1) {
      nowMs += 10;
      const created = await req('/api/rounds', { method: 'POST', body: { nickname: '分页测试' } });
      createdIds.push(created.json.roundId);
    }
    // 制造不同状态：1 个 ended，1 个 interrupted
    const endTarget = createdIds[1];
    nowMs += 1000;
    assert.equal((await req(`/api/rounds/${endTarget}/finish`, { method: 'POST', body: { finalScore: 0, durationMs: 100 } })).status, 200);
    const abortTarget = createdIds[3];
    assert.equal((await req(`/api/rounds/${abortTarget}/abort`, { method: 'POST' })).status, 204);
    await req('/api/rounds', { method: 'POST', body: { nickname: '其他玩家' } });

    const all = await req('/api/rounds?nickname=' + encodeURIComponent('分页测试') + '&limit=2');
    assert.equal(all.status, 200);
    assert.equal(all.json.items.length, 2);
    assert.ok(all.json.nextCursor);
    assert.deepEqual(all.json.items.map((item) => item.roundId), [createdIds[4], createdIds[3]]);

    const collected = [...all.json.items.map((item) => item.roundId)];
    let cursor = all.json.nextCursor;
    while (cursor) {
      const page = await req(`/api/rounds?nickname=${encodeURIComponent('分页测试')}&limit=2&cursor=${encodeURIComponent(cursor)}`);
      assert.equal(page.status, 200);
      collected.push(...page.json.items.map((item) => item.roundId));
      cursor = page.json.nextCursor;
    }
    assert.deepEqual(collected, [...createdIds].reverse());

    const ended = await req(`/api/rounds?nickname=${encodeURIComponent('分页测试')}&status=ended`);
    assert.equal(ended.json.items.length, 1);
    assert.equal(ended.json.items[0].roundId, endTarget);
    assert.equal(ended.json.items[0].status, 'ended');
    assert.equal(ended.json.items[0].finalScore, 0);
    const interrupted = await req(`/api/rounds?nickname=${encodeURIComponent('分页测试')}&status=interrupted`);
    assert.equal(interrupted.json.items.length, 1);
    assert.equal(interrupted.json.items[0].roundId, abortTarget);
    assert.equal(interrupted.json.items[0].finalScore, null);
    assert.equal(interrupted.json.items[0].durationSeconds, null);

    for (const query of ['status=bogus', 'limit=0', 'limit=101', 'limit=abc', 'cursor=bad-cursor']) {
      const bad = await req(`/api/rounds?${query}`);
      assert.equal(bad.status, 400, query);
      assert.equal(bad.json.error.code, 'INVALID_QUERY', query);
    }
    assert.equal((await req('/api/rounds?limit=1')).json.items.length, 1);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('API 集成：排行榜端到端（同名合并、同分排序、中断排除、Top 10、刷新一致）', async () => {
  const dir = makeTempDir('ebg-api6-');
  let nowMs = Date.parse('2026-12-15T11:00:00.000Z');
  const clock = () => new Date(nowMs);
  const { app, url } = await startApp({ dbDir: dir, clock });
  const req = makeRequester(url);
  try {
    async function playEnded(nickname, score) {
      const created = await req('/api/rounds', { method: 'POST', body: { nickname } });
      const roundId = created.json.roundId;
      const pendingEvents = [];
      for (let seq = 1; seq <= score; seq += 1) {
        pendingEvents.push({ seq, scoreAfter: seq, occurredAt: new Date(nowMs).toISOString() });
      }
      nowMs += 1000;
      const finished = await req(`/api/rounds/${roundId}/finish`, {
        method: 'POST',
        body: { finalScore: score, durationMs: 1000, pendingEvents },
      });
      assert.equal(finished.status, 200);
      return { roundId, endedAt: finished.json.endedAt };
    }

    const b10 = await playEnded('榜-乙', 10);
    const a10 = await playEnded('榜-甲', 10);
    const aHigh = await playEnded('榜-甲', 8);
    const a10again = await playEnded('榜-甲', 10);
    // a10again 与 a10 同分但更晚结束，甲仍取较早的 a10
    const tieA = await playEnded('榜-A', 5);
    const tieB = await playEnded('榜-B', 5);

    const interruptedCreate = await req('/api/rounds', { method: 'POST', body: { nickname: '榜-中断' } });
    for (let seq = 1; seq <= 3; seq += 1) {
      assert.equal(
        (await req(`/api/rounds/${interruptedCreate.json.roundId}/scores`, { method: 'POST', body: { seq, scoreAfter: seq, occurredAt: new Date(nowMs).toISOString() } })).status,
        201
      );
    }
    assert.equal((await req(`/api/rounds/${interruptedCreate.json.roundId}/abort`, { method: 'POST' })).status, 204);
    assert.equal((await req('/api/rounds', { method: 'POST', body: { nickname: '榜-进行中' } })).status, 201);

    const lb = await req('/api/leaderboard');
    assert.equal(lb.status, 200);
    assert.ok(Number.isFinite(Date.parse(lb.json.generatedAt)));
    const byName = Object.fromEntries(lb.json.items.map((item) => [item.nickname, item]));
    assert.equal(byName['榜-甲'].highestScore, 10);
    assert.equal(byName['榜-甲'].achievedAt, a10.endedAt);
    assert.equal(byName['榜-乙'].highestScore, 10);
    assert.ok(lb.json.items.findIndex((i) => i.nickname === '榜-乙') < lb.json.items.findIndex((i) => i.nickname === '榜-甲'));
    assert.ok(lb.json.items.findIndex((i) => i.nickname === '榜-A') < lb.json.items.findIndex((i) => i.nickname === '榜-B'));
    assert.equal(byName['榜-中断'], undefined);
    assert.equal(byName['榜-进行中'], undefined);
    assert.ok(lb.json.items.every((item, index) => item.rank === index + 1));
    for (const item of lb.json.items) {
      assert.equal(typeof item.nickname, 'string');
      assert.equal(typeof item.highestScore, 'number');
      assert.ok(Number.isFinite(Date.parse(item.achievedAt)));
    }
    assert.ok(lb.json.items.length <= 10);
    assert.ok(aHigh.endedAt > a10.endedAt && b10.endedAt < a10.endedAt && a10.endedAt < a10again.endedAt);

    // 构造 12 名玩家验证 Top 10 截断
    for (let i = 1; i <= 12; i += 1) {
      await playEnded(`榜-Top${String(i).padStart(2, '0')}`, 20 + i);
    }
    const top = await req('/api/leaderboard');
    assert.equal(top.json.items.length, 10);
    assert.equal(top.json.items[0].nickname, '榜-Top12');
    assert.equal(top.json.items[0].highestScore, 32);
    assert.equal(top.json.items[9].nickname, '榜-Top03');
    assert.equal(top.json.items[9].highestScore, 23);
    assert.deepEqual(top.json.items.map((i) => i.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.ok(!top.json.items.some((i) => i.nickname === '榜-中断' || i.nickname === '榜-进行中'));

    // 刷新（再次请求）结果一致（忽略 generatedAt）
    const topAgain = await req('/api/leaderboard');
    assert.deepEqual(topAgain.json.items, top.json.items);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('API 集成：并发重复得分与结算/中断竞态', async () => {
  const dir = makeTempDir('ebg-api7-');
  let nowMs = Date.parse('2026-12-15T10:00:00.000Z');
  const clock = () => new Date(nowMs);
  const { app, url } = await startApp({ dbDir: dir, clock });
  const req = makeRequester(url);
  try {
    const created = await req('/api/rounds', { method: 'POST', body: { nickname: '并发玩家' } });
    const roundId = created.json.roundId;
    const occurredAt = new Date(nowMs).toISOString();
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        req(`/api/rounds/${roundId}/scores`, { method: 'POST', body: { seq: 1, scoreAfter: 1, occurredAt } })
      )
    );
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 201]);
    const detail = await req(`/api/rounds/${roundId}`);
    assert.equal(detail.json.scoreEvents.length, 1);
    assert.equal(detail.json.round.lastSeq, 1);

    const raceRound = await req('/api/rounds', { method: 'POST', body: { nickname: '竞态玩家' } });
    nowMs += 100;
    const [finishResult, abortResult] = await Promise.all([
      req(`/api/rounds/${raceRound.json.roundId}/finish`, { method: 'POST', body: { finalScore: 0, durationMs: 100 } }),
      req(`/api/rounds/${raceRound.json.roundId}/abort`, { method: 'POST' }),
    ]);
    assert.equal(abortResult.status, 204);
    const raceDetail = await req(`/api/rounds/${raceRound.json.roundId}`);
    if (raceDetail.json.round.status === 'ended') {
      assert.equal(finishResult.status, 200);
      assert.equal(raceDetail.json.round.finalScore, 0);
    } else {
      assert.equal(raceDetail.json.round.status, 'interrupted');
      assert.equal(finishResult.status, 409);
      assert.equal(finishResult.json.error.code, 'ROUND_TERMINAL');
      assert.equal(raceDetail.json.round.finalScore, null);
    }
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('API 集成：服务重启后对局、得分事件与排行榜持久化', async () => {
  const dir = makeTempDir('ebg-api8-');
  let nowMs = Date.parse('2026-12-15T10:00:00.000Z');
  const clock1 = () => new Date(nowMs);
  const first = await startApp({ dbDir: dir, clock: clock1 });
  const req1 = makeRequester(first.url);
  let roundId;
  try {
    const created = await req1('/api/rounds', { method: 'POST', body: { nickname: '持久玩家' } });
    roundId = created.json.roundId;
    const occurredAt = new Date(nowMs).toISOString();
    assert.equal((await req1(`/api/rounds/${roundId}/scores`, { method: 'POST', body: { seq: 1, scoreAfter: 1, occurredAt } })).status, 201);
    assert.equal((await req1(`/api/rounds/${roundId}/scores`, { method: 'POST', body: { seq: 2, scoreAfter: 2, occurredAt } })).status, 201);
    nowMs += 5000;
    assert.equal((await req1(`/api/rounds/${roundId}/finish`, { method: 'POST', body: { finalScore: 2, durationMs: 4321 } })).status, 200);
  } finally {
    await first.app.close();
  }

  const second = await startApp({ dbDir: dir, clock: () => new Date(nowMs) });
  const req2 = makeRequester(second.url);
  try {
    const detail = await req2(`/api/rounds/${roundId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.json.round.nickname, '持久玩家');
    assert.equal(detail.json.round.status, 'ended');
    assert.equal(detail.json.round.finalScore, 2);
    assert.equal(detail.json.round.durationSeconds, 4);
    assert.deepEqual(detail.json.scoreEvents.map((e) => e.seq), [1, 2]);
    const lb = await req2('/api/leaderboard');
    assert.equal(lb.json.items.length, 1);
    assert.equal(lb.json.items[0].nickname, '持久玩家');
    assert.equal(lb.json.items[0].highestScore, 2);
    const health = await req2('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.status, 'ok');
  } finally {
    await second.app.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
