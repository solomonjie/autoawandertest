import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, createApiClient, sendAbortRequest } from '../../public/js/api-client.js';

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

test('createApiClient：请求路径、方法、请求头与响应解析', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/api/leaderboard')) return jsonResponse(200, { generatedAt: '2026-12-15T12:00:00.000Z', items: [] });
    if (url.endsWith('/api/rounds')) return jsonResponse(201, { roundId: 'r1', nickname: '小明', status: 'in_progress', startedAt: '2026-12-15T10:00:00.000Z', score: 0 });
    if (url.endsWith('/scores')) return jsonResponse(201, { roundId: 'r1', seq: 1, scoreAfter: 1, occurredAt: '2026-12-15T10:00:01.000Z', recordedAt: '2026-12-15T10:00:01.050Z' });
    if (url.endsWith('/finish')) return jsonResponse(200, { roundId: 'r1', status: 'ended', finalScore: 1, durationSeconds: 2, startedAt: '2026-12-15T10:00:00.000Z', endedAt: '2026-12-15T10:00:02.000Z' });
    return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'not found' } });
  };
  const api = createApiClient({ fetchImpl, baseUrl: 'http://127.0.0.1:1' });

  const created = await api.createRound('小明');
  assert.equal(created.roundId, 'r1');
  assert.equal(calls[0].url, 'http://127.0.0.1:1/api/rounds');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].options.body), { nickname: '小明' });

  const event = { seq: 1, scoreAfter: 1, occurredAt: '2026-12-15T10:00:01.000Z' };
  await api.postScore('a/b', event);
  assert.equal(calls[1].url, 'http://127.0.0.1:1/api/rounds/a%2Fb/scores');
  assert.equal(calls[1].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[1].options.body), event);

  await api.finishRound('r1', { finalScore: 1, durationMs: 2000, pendingEvents: [] });
  assert.equal(calls[2].url, 'http://127.0.0.1:1/api/rounds/r1/finish');
  assert.deepEqual(JSON.parse(calls[2].options.body), { finalScore: 1, durationMs: 2000, pendingEvents: [] });

  const leaderboard = await api.getLeaderboard();
  assert.deepEqual(leaderboard.items, []);
  assert.equal(calls[3].url, 'http://127.0.0.1:1/api/leaderboard');
  assert.equal(calls[3].options.method, undefined);
});

test('createApiClient：错误响应解析为 ApiError，非 JSON 响应回退', async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith('/scores')) {
      return jsonResponse(409, { error: { code: 'SEQ_CONFLICT', message: '序号冲突' } });
    }
    if (url.endsWith('/finish')) {
      return jsonResponse(500, 'Internal Server Error');
    }
    return jsonResponse(404, '');
  };
  const api = createApiClient({ fetchImpl });
  await assert.rejects(
    () => api.postScore('r1', { seq: 1, scoreAfter: 1, occurredAt: '2026-12-15T10:00:01.000Z' }),
    (error) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.name, 'ApiError');
      assert.equal(error.status, 409);
      assert.equal(error.code, 'SEQ_CONFLICT');
      assert.equal(error.message, '序号冲突');
      return true;
    }
  );
  await assert.rejects(
    () => api.finishRound('r1', { finalScore: 0, durationMs: 0 }),
    (error) => error instanceof ApiError && error.status === 500 && error.code === 'HTTP_ERROR'
  );
  await assert.rejects(
    () => api.createRound('x'),
    (error) => error instanceof ApiError && error.status === 404 && error.code === 'HTTP_ERROR'
  );
});

test('sendAbortRequest：优先 sendBeacon，失败回退 fetch keepalive，再回退 none', async () => {
  const calls = [];
  const beaconOk = sendAbortRequest('round-1', {
    navigatorRef: {
      sendBeacon(url) {
        calls.push(['beacon', url]);
        return true;
      },
    },
    fetchImpl: async () => {
      calls.push(['fetch']);
    },
  });
  assert.equal(beaconOk, 'beacon');
  assert.deepEqual(calls, [['beacon', '/api/rounds/round-1/abort']]);

  const fallbackCalls = [];
  const fallbackFetch = async (url, options) => {
    fallbackCalls.push({ url, options });
    return { ok: true };
  };
  const beaconFalse = sendAbortRequest('round/2', {
    navigatorRef: { sendBeacon: () => false },
    fetchImpl: fallbackFetch,
    baseUrl: 'http://localhost:3000',
  });
  assert.equal(beaconFalse, 'fetch');
  assert.equal(fallbackCalls[0].url, 'http://localhost:3000/api/rounds/round%2F2/abort');
  assert.equal(fallbackCalls[0].options.method, 'POST');
  assert.equal(fallbackCalls[0].options.keepalive, true);

  let beaconThrown = false;
  const beaconError = sendAbortRequest('round-3', {
    navigatorRef: {
      sendBeacon() {
        beaconThrown = true;
        throw new Error('blocked');
      },
    },
    fetchImpl: async () => ({ ok: true }),
  });
  assert.equal(beaconError, 'fetch');
  assert.equal(beaconThrown, true);

  const none = sendAbortRequest('round-4', {
    navigatorRef: {},
    fetchImpl: null,
  });
  assert.equal(none, 'none');
});
