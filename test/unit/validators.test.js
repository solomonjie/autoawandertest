import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeCursor,
  encodeCursor,
  isIsoUtcTimestamp,
  normalizeNickname,
  parseFinishPayload,
  parseListQuery,
  parseScoreEvent,
} from '../../src/server/validators.js';

test('normalizeNickname: 长度边界与规范化', () => {
  assert.deepEqual(normalizeNickname('小明'), { ok: true, value: '小明' });
  assert.deepEqual(normalizeNickname('  小明  '), { ok: true, value: '小明' });
  assert.deepEqual(normalizeNickname('a'), { ok: true, value: 'a' });
  assert.deepEqual(normalizeNickname('a'.repeat(12)), { ok: true, value: 'a'.repeat(12) });
  assert.equal(normalizeNickname('a'.repeat(13)).ok, false);
  assert.equal(normalizeNickname('').ok, false);
  assert.equal(normalizeNickname('   ').ok, false);
  assert.deepEqual(normalizeNickname('a b'), { ok: true, value: 'a b' });
  assert.deepEqual(normalizeNickname('😀'.repeat(12)), { ok: true, value: '😀'.repeat(12) });
  assert.equal(normalizeNickname('😀'.repeat(13)).ok, false);
  assert.equal(normalizeNickname(null).ok, false);
  assert.equal(normalizeNickname(undefined).ok, false);
  assert.equal(normalizeNickname(123).ok, false);
  assert.equal(normalizeNickname(['小明']).ok, false);
  assert.equal(normalizeNickname({ name: '小明' }).ok, false);
});

test('isIsoUtcTimestamp: 合法性校验', () => {
  assert.equal(isIsoUtcTimestamp('2026-12-15T10:50:00.123Z'), true);
  assert.equal(isIsoUtcTimestamp('2026-12-15T10:50:00Z'), true);
  assert.equal(isIsoUtcTimestamp('2026-12-15T10:50:00+08:00'), false);
  assert.equal(isIsoUtcTimestamp('2026-12-15 10:50:00Z'), false);
  assert.equal(isIsoUtcTimestamp('2026-12-15T10:50:00.123456Z'), false);
  assert.equal(isIsoUtcTimestamp('2026-12-15T10:50:00.1Z'), true);
  assert.equal(isIsoUtcTimestamp('2024-02-29T23:59:59.999Z'), true);
  assert.equal(isIsoUtcTimestamp('2025-02-29T00:00:00Z'), false);
  assert.equal(isIsoUtcTimestamp('2026-02-31T00:00:00Z'), false);
  assert.equal(isIsoUtcTimestamp('2026-13-01T00:00:00Z'), false);
  assert.equal(isIsoUtcTimestamp('2026-12-15T24:00:00Z'), false);
  assert.equal(isIsoUtcTimestamp('not-a-date'), false);
  assert.equal(isIsoUtcTimestamp(1700000000000), false);
  assert.equal(isIsoUtcTimestamp(null), false);
});

test('parseScoreEvent: 结构与类型校验', () => {
  const valid = { seq: 1, scoreAfter: 1, occurredAt: '2026-12-15T10:50:00.123Z' };
  assert.deepEqual(parseScoreEvent(valid), { ok: true, value: valid });
  assert.equal(parseScoreEvent({ ...valid, seq: 0 }).ok, false);
  assert.equal(parseScoreEvent({ ...valid, seq: -1 }).ok, false);
  assert.equal(parseScoreEvent({ ...valid, seq: 1.5 }).ok, false);
  assert.equal(parseScoreEvent({ ...valid, seq: '1' }).ok, false);
  assert.equal(parseScoreEvent({ ...valid, scoreAfter: 1.2 }).ok, false);
  assert.equal(parseScoreEvent({ ...valid, seq: 1e300 }).ok, false);
  assert.equal(parseScoreEvent({ ...valid, seq: Number.MAX_SAFE_INTEGER + 2 }).ok, false);
  assert.equal(parseScoreEvent({ ...valid, scoreAfter: 1e300 }).ok, false);
  assert.equal(parseScoreEvent({ ...valid, occurredAt: '2026-12-15' }).ok, false);
  assert.equal(parseScoreEvent({ seq: 1, scoreAfter: 1 }).ok, false);
  assert.equal(parseScoreEvent(null).ok, false);
  assert.equal(parseScoreEvent([]).ok, false);
});

test('parseFinishPayload: 合法与非法负载', () => {
  const valid = parseFinishPayload({ finalScore: 0, durationMs: 0 });
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.value, { finalScore: 0, durationMs: 0, pendingEvents: [] });

  const withPending = parseFinishPayload({
    finalScore: 2,
    durationMs: 8321,
    pendingEvents: [
      { seq: 1, scoreAfter: 1, occurredAt: '2026-12-15T10:50:01.000Z' },
      { seq: 2, scoreAfter: 2, occurredAt: '2026-12-15T10:50:02.000Z' },
    ],
  });
  assert.equal(withPending.ok, true);
  assert.equal(withPending.value.pendingEvents.length, 2);

  assert.equal(parseFinishPayload({ finalScore: -1, durationMs: 0 }).ok, false);
  assert.equal(parseFinishPayload({ finalScore: 1.5, durationMs: 0 }).ok, false);
  assert.equal(parseFinishPayload({ finalScore: 0, durationMs: '10' }).ok, false);
  assert.equal(parseFinishPayload({ finalScore: 0, durationMs: 1.5 }).ok, false);
  assert.equal(parseFinishPayload({ finalScore: 1e300, durationMs: 0 }).ok, false);
  assert.equal(parseFinishPayload({ finalScore: 0, durationMs: 1e300 }).ok, false);
  assert.equal(parseFinishPayload({ finalScore: 0, durationMs: Number.MAX_SAFE_INTEGER + 2 }).ok, false);
  assert.equal(parseFinishPayload({ finalScore: 0 }).ok, false);
  assert.equal(parseFinishPayload({ finalScore: 0, durationMs: 0, pendingEvents: {} }).ok, false);
  assert.equal(parseFinishPayload({ finalScore: 0, durationMs: 0, pendingEvents: [{ seq: 0, scoreAfter: 0, occurredAt: '2026-12-15T10:50:00Z' }] }).ok, false);
  assert.equal(parseFinishPayload(null).ok, false);
});

test('cursor 编解码与非法游标', () => {
  const cursor = encodeCursor({ startedAt: '2026-12-15T10:50:00.123Z', roundId: 'round-1' });
  assert.deepEqual(decodeCursor(cursor), { startedAt: '2026-12-15T10:50:00.123Z', roundId: 'round-1' });
  assert.equal(decodeCursor(''), null);
  assert.equal(decodeCursor('!!!not-base64!!!'), null);
  assert.equal(decodeCursor(Buffer.from('{"s":1,"i":"x"}').toString('base64url')), null);
  assert.equal(decodeCursor(Buffer.from('{"s":"bad","i":"x"}').toString('base64url')), null);
  assert.equal(decodeCursor(Buffer.from('{"s":"2026-12-15T10:50:00Z"}').toString('base64url')), null);
  assert.equal(decodeCursor(Buffer.from('[]').toString('base64url')), null);
});

test('parseListQuery: 过滤与分页参数校验', () => {
  const defaults = parseListQuery(new URLSearchParams(''));
  assert.deepEqual(defaults, { ok: true, value: { status: undefined, nickname: undefined, limit: 20, cursor: null } });

  const cursor = encodeCursor({ startedAt: '2026-12-15T10:50:00.123Z', roundId: 'round-1' });
  const full = parseListQuery(new URLSearchParams(`status=ended&nickname=%20小明%20&limit=100&cursor=${cursor}`));
  assert.equal(full.ok, true);
  assert.equal(full.value.status, 'ended');
  assert.equal(full.value.nickname, '小明');
  assert.equal(full.value.limit, 100);
  assert.deepEqual(full.value.cursor, { startedAt: '2026-12-15T10:50:00.123Z', roundId: 'round-1' });

  assert.equal(parseListQuery(new URLSearchParams('status=unknown')).ok, false);
  assert.equal(parseListQuery(new URLSearchParams('limit=0')).ok, false);
  assert.equal(parseListQuery(new URLSearchParams('limit=101')).ok, false);
  assert.equal(parseListQuery(new URLSearchParams('limit=abc')).ok, false);
  assert.equal(parseListQuery(new URLSearchParams('limit=1.5')).ok, false);
  assert.equal(parseListQuery(new URLSearchParams('cursor=bad')).ok, false);
  assert.equal(parseListQuery(new URLSearchParams('limit=1')).value.limit, 1);
});
