import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AppError } from '../../src/server/errors.js';
import { Repository } from '../../src/server/repository.js';
import { RoundService } from '../../src/server/round-service.js';

const schemaPath = path.resolve('schema.sql');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ebg-round-'));
  const repo = Repository.open({ dbPath: path.join(dir, 'app.db'), schemaPath });
  let nowMs = Date.parse('2026-12-15T10:00:00.000Z');
  const service = new RoundService({
    repository: repo,
    config: { durationToleranceMs: 2000 },
    clock: () => new Date(nowMs),
    logger: null,
  });
  const advance = (ms) => {
    nowMs += ms;
  };
  const cleanup = () => {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  };
  return { repo, service, advance, cleanup };
}

function expectAppError(fn, status, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.status, status);
    assert.equal(error.code, code);
    return true;
  });
}

const event = (seq) => ({ seq, scoreAfter: seq, occurredAt: '2026-12-15T10:00:01.000Z' });

test('createRound：创建进行中对局并规范化昵称', () => {
  const { service, repo, cleanup } = setup();
  try {
    const created = service.createRound({ nickname: '  小明  ' });
    assert.equal(created.nickname, '小明');
    assert.equal(created.status, 'in_progress');
    assert.equal(created.score, 0);
    assert.equal(created.startedAt, '2026-12-15T10:00:00.000Z');
    assert.match(created.roundId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const stored = repo.findRoundById(created.roundId);
    assert.equal(stored.nickname, '小明');
    assert.equal(stored.status, 'in_progress');
    assert.equal(stored.lastSeq, 0);

    expectAppError(() => service.createRound({ nickname: '' }), 400, 'INVALID_NICKNAME');
    expectAppError(() => service.createRound({ nickname: '   ' }), 400, 'INVALID_NICKNAME');
    expectAppError(() => service.createRound({ nickname: 'a'.repeat(13) }), 400, 'INVALID_NICKNAME');
    expectAppError(() => service.createRound({ nickname: 123 }), 400, 'INVALID_NICKNAME');
    expectAppError(() => service.createRound({}), 400, 'INVALID_NICKNAME');
    expectAppError(() => service.createRound(null), 400, 'INVALID_PAYLOAD');
    expectAppError(() => service.createRound([]), 400, 'INVALID_PAYLOAD');
  } finally {
    cleanup();
  }
});

test('recordScore：顺序记录、幂等重放、冲突与校验', () => {
  const { service, repo, advance, cleanup } = setup();
  try {
    const { roundId } = service.createRound({ nickname: '玩家1' });

    expectAppError(() => service.recordScore('missing', event(1)), 404, 'ROUND_NOT_FOUND');
    expectAppError(() => service.recordScore(roundId, { seq: 2, scoreAfter: 2, occurredAt: 'bad' }), 400, 'INVALID_PAYLOAD');
    expectAppError(() => service.recordScore(roundId, { seq: 0, scoreAfter: 0, occurredAt: '2026-12-15T10:00:01.000Z' }), 400, 'INVALID_PAYLOAD');
    expectAppError(() => service.recordScore(roundId, { seq: 2, scoreAfter: 2, occurredAt: '2026-12-15T10:00:01.000Z' }), 409, 'SEQ_OUT_OF_ORDER');
    expectAppError(() => service.recordScore(roundId, { seq: 1, scoreAfter: 2, occurredAt: '2026-12-15T10:00:01.000Z' }), 422, 'SCORE_MISMATCH');

    advance(50);
    const first = service.recordScore(roundId, event(1));
    assert.equal(first.status, 201);
    assert.equal(first.body.roundId, roundId);
    assert.equal(first.body.seq, 1);
    assert.equal(first.body.scoreAfter, 1);
    assert.equal(first.body.occurredAt, '2026-12-15T10:00:01.000Z');
    assert.equal(first.body.recordedAt, '2026-12-15T10:00:00.050Z');
    assert.equal(repo.findRoundById(roundId).lastSeq, 1);

    advance(50);
    const replay = service.recordScore(roundId, event(1));
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body, first.body);
    assert.equal(repo.listScoreEvents(roundId).length, 1);

    expectAppError(
      () => service.recordScore(roundId, { seq: 1, scoreAfter: 2, occurredAt: '2026-12-15T10:00:01.000Z' }),
      409,
      'SEQ_CONFLICT'
    );
    expectAppError(() => service.recordScore(roundId, event(3)), 409, 'SEQ_OUT_OF_ORDER');

    const second = service.recordScore(roundId, event(2));
    assert.equal(second.status, 201);
    assert.equal(repo.findRoundById(roundId).lastSeq, 2);
    assert.deepEqual(repo.listScoreEvents(roundId).map((e) => e.seq), [1, 2]);
  } finally {
    cleanup();
  }
});

test('finishRound：待补传事件、终态与幂等', () => {
  const { service, repo, advance, cleanup } = setup();
  try {
    const { roundId } = service.createRound({ nickname: '结算玩家' });
    advance(10);
    service.recordScore(roundId, event(1));
    advance(10000);

    const result = service.finishRound(roundId, {
      finalScore: 3,
      durationMs: 8321,
      pendingEvents: [event(1), event(2), event(3)],
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.status, 'ended');
    assert.equal(result.body.finalScore, 3);
    assert.equal(result.body.durationSeconds, 8);
    assert.equal(result.body.startedAt, '2026-12-15T10:00:00.000Z');
    assert.equal(result.body.endedAt, '2026-12-15T10:00:10.010Z');

    const stored = repo.findRoundById(roundId);
    assert.equal(stored.status, 'ended');
    assert.equal(stored.finalScore, 3);
    assert.equal(stored.durationSeconds, 8);
    assert.equal(stored.lastSeq, 3);
    assert.deepEqual(repo.listScoreEvents(roundId).map((e) => e.seq), [1, 2, 3]);

    const replay = service.finishRound(roundId, { finalScore: 3, durationMs: 8324 });
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body, result.body);

    expectAppError(() => service.finishRound(roundId, { finalScore: 4, durationMs: 8321 }), 409, 'FINISH_CONFLICT');
    expectAppError(() => service.finishRound(roundId, { finalScore: 3, durationMs: 9000 }), 409, 'FINISH_CONFLICT');
    expectAppError(() => service.recordScore(roundId, event(4)), 409, 'ROUND_TERMINAL');
    const replayEvent = service.recordScore(roundId, event(1));
    assert.equal(replayEvent.status, 200);
    expectAppError(() => service.finishRound('missing', { finalScore: 0, durationMs: 0 }), 404, 'ROUND_NOT_FOUND');
  } finally {
    cleanup();
  }
});

test('finishRound：补传失败整体回滚与各类 422', () => {
  const { service, repo, advance, cleanup } = setup();
  try {
    const { roundId } = service.createRound({ nickname: '回滚玩家' });
    advance(10000);

    expectAppError(
      () => service.finishRound(roundId, { finalScore: 2, durationMs: 100, pendingEvents: [event(2)] }),
      422,
      'PENDING_EVENTS_INVALID'
    );
    expectAppError(
      () =>
        service.finishRound(roundId, {
          finalScore: 2,
          durationMs: 100,
          pendingEvents: [{ seq: 1, scoreAfter: 2, occurredAt: '2026-12-15T10:00:01.000Z' }],
        }),
      422,
      'PENDING_EVENTS_INVALID'
    );
    expectAppError(
      () => service.finishRound(roundId, { finalScore: 1, durationMs: 100 }),
      422,
      'SCORE_MISMATCH'
    );
    expectAppError(() => service.finishRound(roundId, { finalScore: 0, durationMs: -1 }), 422, 'DURATION_OUT_OF_RANGE');
    expectAppError(() => service.finishRound(roundId, { finalScore: 0, durationMs: 12001 }), 422, 'DURATION_OUT_OF_RANGE');

    let stored = repo.findRoundById(roundId);
    assert.equal(stored.status, 'in_progress');
    assert.equal(stored.lastSeq, 0);
    assert.equal(repo.listScoreEvents(roundId).length, 0);

    const boundary = service.finishRound(roundId, { finalScore: 0, durationMs: 12000 });
    assert.equal(boundary.status, 200);
    assert.equal(boundary.body.finalScore, 0);
    assert.equal(boundary.body.durationSeconds, 12);

    const zero = service.createRound({ nickname: '零分玩家' });
    advance(500);
    const zeroResult = service.finishRound(zero.roundId, { finalScore: 0, durationMs: 0 });
    assert.equal(zeroResult.body.finalScore, 0);
    assert.equal(zeroResult.body.durationSeconds, 0);

    const rounding = service.createRound({ nickname: '换算玩家' });
    advance(12000);
    const roundingResult = service.finishRound(rounding.roundId, { finalScore: 0, durationMs: 8500 });
    assert.equal(roundingResult.body.durationSeconds, 9);
    stored = repo.findRoundById(rounding.roundId);
    assert.equal(stored.durationSeconds, 9);
  } finally {
    cleanup();
  }
});

test('abortRound：中断终态、保留已上报事件且幂等', () => {
  const { service, repo, advance, cleanup } = setup();
  try {
    const { roundId } = service.createRound({ nickname: '中断玩家' });
    service.recordScore(roundId, event(1));
    service.recordScore(roundId, event(2));
    advance(500);
    const refused = service.abortRound(roundId);
    assert.equal(refused.status, 204);

    const stored = repo.findRoundById(roundId);
    assert.equal(stored.status, 'interrupted');
    assert.equal(stored.endedAt, '2026-12-15T10:00:00.500Z');
    assert.equal(stored.finalScore, null);
    assert.equal(stored.durationSeconds, null);
    assert.equal(stored.lastSeq, 2);
    assert.deepEqual(repo.listScoreEvents(roundId).map((e) => e.seq), [1, 2]);

    advance(500);
    assert.equal(service.abortRound(roundId).status, 204);
    assert.equal(repo.findRoundById(roundId).endedAt, '2026-12-15T10:00:00.500Z');

    expectAppError(() => service.finishRound(roundId, { finalScore: 2, durationMs: 100 }), 409, 'ROUND_TERMINAL');
    expectAppError(() => service.recordScore(roundId, event(3)), 409, 'ROUND_TERMINAL');
    assert.equal(service.recordScore(roundId, event(1)).status, 200);
    expectAppError(() => service.abortRound('missing'), 404, 'ROUND_NOT_FOUND');

    const ended = service.createRound({ nickname: '已结束玩家' });
    advance(100);
    service.finishRound(ended.roundId, { finalScore: 0, durationMs: 0 });
    assert.equal(service.abortRound(ended.roundId).status, 204);
    const endedRound = repo.findRoundById(ended.roundId);
    assert.equal(endedRound.status, 'ended');
    assert.equal(endedRound.finalScore, 0);
  } finally {
    cleanup();
  }
});
