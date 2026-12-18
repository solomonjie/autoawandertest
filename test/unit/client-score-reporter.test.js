import assert from 'node:assert/strict';
import test from 'node:test';
import { ScoreReporter } from '../../public/js/score-reporter.js';

function apiError(status, code) {
  const error = new Error(code || 'error');
  error.status = status;
  error.code = code;
  return error;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const ev = (seq) => ({ seq, scoreAfter: seq, occurredAt: `2026-12-15T10:00:0${seq}.000Z` });

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('ScoreReporter：事件按顺序逐个上报，前一个完成后才发送下一个', async () => {
  const posted = [];
  const gates = [];
  const reporter = new ScoreReporter({
    roundId: 'r1',
    postScore: (roundId, event) => {
      posted.push({ roundId, event });
      const gate = deferred();
      gates.push(gate);
      return gate.promise;
    },
    finishRound: async () => ({}),
    sendAbort: () => 'beacon',
  });

  reporter.enqueue(ev(1));
  reporter.enqueue(ev(2));
  reporter.enqueue(ev(3));
  await flush();
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0], { roundId: 'r1', event: ev(1) });
  assert.equal(reporter.getPendingEvents().length, 3);

  gates[0].resolve({});
  await flush();
  assert.equal(posted.length, 2);
  assert.equal(posted[1].event.seq, 2);
  gates[1].resolve({});
  await flush();
  assert.equal(posted.length, 3);
  assert.equal(posted[2].event.seq, 3);
  gates[2].resolve({});
  await flush();
  assert.equal(reporter.getPendingEvents().length, 0);
  assert.deepEqual(posted.map((p) => p.event.seq), [1, 2, 3]);
  assert.deepEqual(reporter.getPendingEvents(), []);
});

test('ScoreReporter：瞬时失败按 200→400→800→1600→2000 退避重试，成功后重置退避', async () => {
  const delays = [];
  let attempts = 0;
  const reporter = new ScoreReporter({
    roundId: 'r1',
    postScore: async () => {
      attempts += 1;
      if (attempts <= 5) throw apiError(503, 'UNAVAILABLE');
      return {};
    },
    finishRound: async () => ({}),
    sendAbort: () => 'beacon',
    sleep: async (ms) => {
      delays.push(ms);
    },
  });

  reporter.enqueue(ev(1));
  for (let i = 0; i < 30; i += 1) await flush();
  assert.equal(attempts, 6);
  assert.deepEqual(delays, [200, 400, 800, 1600, 2000]);
  assert.equal(reporter.getPendingEvents().length, 0);

  // 网络异常（无 status）同样重试，成功后下一次事件的退避重置为 200
  let secondAttempts = 0;
  const delays2 = [];
  const reporter2 = new ScoreReporter({
    roundId: 'r2',
    postScore: async () => {
      secondAttempts += 1;
      if (secondAttempts <= 3 || secondAttempts === 5) throw new TypeError('Failed to fetch');
      return {};
    },
    finishRound: async () => ({}),
    sendAbort: () => 'beacon',
    sleep: async (ms) => {
      delays2.push(ms);
    },
  });
  reporter2.enqueue(ev(1));
  for (let i = 0; i < 30; i += 1) await flush();
  assert.equal(secondAttempts, 4);
  assert.deepEqual(delays2, [200, 400, 800]);
  reporter2.enqueue(ev(2));
  for (let i = 0; i < 30; i += 1) await flush();
  assert.equal(secondAttempts, 6);
  assert.deepEqual(delays2, [200, 400, 800, 200]);
});

test('ScoreReporter：409 ROUND_TERMINAL 停止并清空队列，后续入队被忽略', async () => {
  const delays = [];
  let calls = 0;
  const reporter = new ScoreReporter({
    roundId: 'r1',
    postScore: async () => {
      calls += 1;
      throw apiError(409, 'ROUND_TERMINAL');
    },
    finishRound: async () => ({}),
    sendAbort: () => 'beacon',
    sleep: async (ms) => {
      delays.push(ms);
    },
  });
  reporter.enqueue(ev(1));
  reporter.enqueue(ev(2));
  for (let i = 0; i < 10; i += 1) await flush();
  assert.equal(calls, 1);
  assert.deepEqual(delays, []);
  assert.deepEqual(reporter.getPendingEvents(), []);
  reporter.enqueue(ev(3));
  for (let i = 0; i < 10; i += 1) await flush();
  assert.equal(calls, 1);
});

test('ScoreReporter：其他 4xx 丢弃当前事件并继续后续事件，不重试', async () => {
  const delays = [];
  const attempts = [];
  const reporter = new ScoreReporter({
    roundId: 'r1',
    postScore: async (roundId, event) => {
      attempts.push(event.seq);
      if (event.seq === 1) throw apiError(422, 'SCORE_MISMATCH');
      if (event.seq === 2) throw apiError(409, 'SEQ_CONFLICT');
      return {};
    },
    finishRound: async () => ({}),
    sendAbort: () => 'beacon',
    sleep: async (ms) => {
      delays.push(ms);
    },
  });
  reporter.enqueue(ev(1));
  reporter.enqueue(ev(2));
  reporter.enqueue(ev(3));
  for (let i = 0; i < 20; i += 1) await flush();
  assert.deepEqual(attempts, [1, 2, 3]);
  assert.deepEqual(delays, []);
  assert.deepEqual(reporter.getPendingEvents(), []);
});

test('ScoreReporter：finish 携带待补传事件，单次发送并清理队列', async () => {
  const finishCalls = [];
  const gate = deferred();
  let postCalls = 0;
  let resolvePost;
  const postGate = new Promise((res) => {
    resolvePost = res;
  });
  const reporter = new ScoreReporter({
    roundId: 'r1',
    postScore: () => {
      postCalls += 1;
      return postGate;
    },
    finishRound: async (roundId, payload) => {
      finishCalls.push({ roundId, payload });
      return gate.promise;
    },
    sendAbort: () => 'beacon',
  });

  reporter.enqueue(ev(1));
  reporter.enqueue(ev(2));
  await flush();
  assert.equal(postCalls, 1);

  const p1 = reporter.finish({ finalScore: 2, durationMs: 1500 });
  const p2 = reporter.finish({ finalScore: 2, durationMs: 1500 });
  assert.equal(p1, p2);
  await flush();
  assert.equal(finishCalls.length, 1);
  assert.deepEqual(finishCalls[0], {
    roundId: 'r1',
    payload: {
      finalScore: 2,
      durationMs: 1500,
      pendingEvents: [ev(1), ev(2)],
    },
  });
  const response = { roundId: 'r1', status: 'ended', finalScore: 2, durationSeconds: 2 };
  gate.resolve(response);
  assert.equal(await p1, response);
  assert.deepEqual(reporter.getPendingEvents(), []);

  // finish 成功后上报停止，未完成的上报结果不再影响状态
  resolvePost({});
  await flush();
  assert.deepEqual(reporter.getPendingEvents(), []);
  reporter.enqueue(ev(9));
  assert.equal(postCalls, 1);
});

test('ScoreReporter：finish 瞬时失败重试并退避，4xx 直接抛出且不重试', async () => {
  const delays = [];
  let finishAttempts = 0;
  const reporter = new ScoreReporter({
    roundId: 'r1',
    postScore: async () => {
      throw apiError(500, 'INTERNAL_ERROR');
    },
    finishRound: async () => {
      finishAttempts += 1;
      if (finishAttempts <= 2) throw apiError(500, 'INTERNAL_ERROR');
      return { roundId: 'r1', status: 'ended', finalScore: 0, durationSeconds: 1 };
    },
    sendAbort: () => 'beacon',
    sleep: async (ms) => {
      delays.push(ms);
    },
  });
  const result = await reporter.finish({ finalScore: 0, durationMs: 1000 });
  assert.equal(result.status, 'ended');
  assert.equal(finishAttempts, 3);
  assert.deepEqual(delays, [200, 400]);

  const delays2 = [];
  let attempts2 = 0;
  const reporter4xx = new ScoreReporter({
    roundId: 'r2',
    postScore: async () => ({}),
    finishRound: async () => {
      attempts2 += 1;
      throw apiError(422, 'PENDING_EVENTS_INVALID');
    },
    sendAbort: () => 'beacon',
    sleep: async (ms) => {
      delays2.push(ms);
    },
  });
  await assert.rejects(
    () => reporter4xx.finish({ finalScore: 0, durationMs: 0 }),
    (error) => error.status === 422 && error.code === 'PENDING_EVENTS_INVALID'
  );
  assert.equal(attempts2, 1);
  assert.deepEqual(delays2, []);
});

test('ScoreReporter：finish 服务器永久不可达（网络错误）时最多尝试 6 次后 reject，不再无限请求', async () => {
  const delays = [];
  let finishAttempts = 0;
  let lastError;
  const reporter = new ScoreReporter({
    roundId: 'r1',
    postScore: async () => ({}),
    finishRound: async () => {
      finishAttempts += 1;
      lastError = new TypeError('Failed to fetch');
      throw lastError;
    },
    sendAbort: () => 'beacon',
    sleep: async (ms) => {
      delays.push(ms);
      // 让出事件循环：若回归为无限循环，node:test 超时仍可触发
      await new Promise((resolve) => setImmediate(resolve));
    },
  });

  const first = reporter.finish({ finalScore: 3, durationMs: 2000 });
  await assert.rejects(
    () => first,
    (error) => error.code === 'FINISH_RETRY_EXHAUSTED' && error.cause === lastError && error.status === undefined
  );
  assert.equal(finishAttempts, 6);
  assert.deepEqual(delays, [200, 400, 800, 1600, 2000]);

  // reject 后不再有后台重试；再次调用 finish 返回同一 Promise，也不发新请求
  for (let i = 0; i < 10; i += 1) await flush();
  assert.equal(finishAttempts, 6);
  const second = reporter.finish({ finalScore: 3, durationMs: 2000 });
  assert.equal(second, first);
  await assert.rejects(() => second, (error) => error.code === 'FINISH_RETRY_EXHAUSTED');
  assert.equal(finishAttempts, 6);
});

test('ScoreReporter：finish 持续 5xx 同样在 6 次后 reject，cause 保留最后一次 503', async () => {
  const delays = [];
  let finishAttempts = 0;
  const reporter = new ScoreReporter({
    roundId: 'r1',
    postScore: async () => ({}),
    finishRound: async () => {
      finishAttempts += 1;
      throw apiError(503, 'UNAVAILABLE');
    },
    sendAbort: () => 'beacon',
    sleep: async (ms) => {
      delays.push(ms);
      // 让出事件循环：若回归为无限循环，node:test 超时仍可触发
      await new Promise((resolve) => setImmediate(resolve));
    },
  });
  await assert.rejects(
    () => reporter.finish({ finalScore: 1, durationMs: 1000 }),
    (error) => error.code === 'FINISH_RETRY_EXHAUSTED' && error.cause?.status === 503 && error.cause?.code === 'UNAVAILABLE'
  );
  assert.equal(finishAttempts, 6);
  assert.deepEqual(delays, [200, 400, 800, 1600, 2000]);
});

test('ScoreReporter：maxFinishAttempts 可配置，达到上限即 reject 且不再 sleep', async () => {
  const delays = [];
  let finishAttempts = 0;
  const reporter = new ScoreReporter({
    roundId: 'r1',
    postScore: async () => ({}),
    finishRound: async () => {
      finishAttempts += 1;
      throw new TypeError('Failed to fetch');
    },
    sendAbort: () => 'beacon',
    maxFinishAttempts: 2,
    sleep: async (ms) => {
      delays.push(ms);
      // 让出事件循环：若回归为无限循环，node:test 超时仍可触发
      await new Promise((resolve) => setImmediate(resolve));
    },
  });
  await assert.rejects(
    () => reporter.finish({ finalScore: 0, durationMs: 500 }),
    (error) => error.code === 'FINISH_RETRY_EXHAUSTED'
  );
  assert.equal(finishAttempts, 2);
  assert.deepEqual(delays, [200]);
});

test('ScoreReporter：finish 在最后一次允许的尝试成功时正常 resolve（边界）', async () => {
  const delays = [];
  let finishAttempts = 0;
  const response = { roundId: 'r1', status: 'ended', finalScore: 4, durationSeconds: 3 };
  const reporter = new ScoreReporter({
    roundId: 'r1',
    postScore: async () => ({}),
    finishRound: async () => {
      finishAttempts += 1;
      if (finishAttempts < 6) throw apiError(503, 'UNAVAILABLE');
      return response;
    },
    sendAbort: () => 'beacon',
    sleep: async (ms) => {
      delays.push(ms);
      // 让出事件循环：若回归为无限循环，node:test 超时仍可触发
      await new Promise((resolve) => setImmediate(resolve));
    },
  });
  assert.equal(await reporter.finish({ finalScore: 4, durationMs: 3000 }), response);
  assert.equal(finishAttempts, 6);
  assert.deepEqual(delays, [200, 400, 800, 1600, 2000]);
});

test('ScoreReporter：finish 重试中遇到 4xx 仍直接抛出原错误，不包装为超限错误', async () => {
  const delays = [];
  let finishAttempts = 0;
  const reporter = new ScoreReporter({
    roundId: 'r1',
    postScore: async () => ({}),
    finishRound: async () => {
      finishAttempts += 1;
      if (finishAttempts <= 2) throw apiError(503, 'UNAVAILABLE');
      throw apiError(422, 'PENDING_EVENTS_INVALID');
    },
    sendAbort: () => 'beacon',
    sleep: async (ms) => {
      delays.push(ms);
      // 让出事件循环：若回归为无限循环，node:test 超时仍可触发
      await new Promise((resolve) => setImmediate(resolve));
    },
  });
  await assert.rejects(
    () => reporter.finish({ finalScore: 0, durationMs: 0 }),
    (error) => error.status === 422 && error.code === 'PENDING_EVENTS_INVALID'
  );
  assert.equal(finishAttempts, 3);
  assert.deepEqual(delays, [200, 400]);
});

test('ScoreReporter：abort 最多发送一次并透传选项', () => {
  const calls = [];
  const reporter = new ScoreReporter({
    roundId: 'r1',
    postScore: async () => ({}),
    finishRound: async () => ({}),
    sendAbort: (roundId, options) => {
      calls.push({ roundId, options });
      return 'beacon';
    },
  });
  const options = { navigatorRef: {} };
  assert.equal(reporter.abort(options), 'beacon');
  assert.equal(reporter.abort(options), 'skipped');
  assert.equal(reporter.abort(), 'skipped');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { roundId: 'r1', options });
});
