import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_GAME_CONFIG, computeSpawnIntervalMs, computeSpeed } from '../../public/js/game-config.js';
import { GameEngine, rectsIntersect } from '../../public/js/game-engine.js';

function makeEngine(overrides = {}) {
  let nowMs = Date.parse('2026-12-15T10:00:00.000Z');
  const clock = () => new Date(nowMs);
  const engine = new GameEngine({
    config: DEFAULT_GAME_CONFIG,
    rng: () => 0.5,
    now: clock,
    ...overrides,
  });
  return { engine, advanceClock: (ms) => { nowMs += ms; } };
}

function pushGoose(engine, goose) {
  const base = {
    id: 9000 + engine.geese.length,
    x: 0,
    y: DEFAULT_GAME_CONFIG.groundY - DEFAULT_GAME_CONFIG.goose.height,
    width: DEFAULT_GAME_CONFIG.goose.width,
    height: DEFAULT_GAME_CONFIG.goose.height,
    passed: false,
    variant: 'normal',
  };
  engine.geese.push({ ...base, ...goose });
}

function freezeSpawn(engine) {
  engine.spawnTimerMs = 1e9;
}

test('难度曲线：速度随分数单调提升并在上限封顶，生成间隔单调缩短并在下限封顶', () => {
  const cfg = DEFAULT_GAME_CONFIG;
  assert.equal(computeSpeed(0, cfg), 200);
  assert.equal(computeSpeed(5, cfg), 220);
  assert.equal(computeSpeed(10, cfg), 240);
  assert.equal(computeSpeed(15, cfg), 260);
  assert.equal(computeSpeed(19, cfg), 276);
  assert.equal(computeSpeed(30, cfg), 320);
  assert.equal(computeSpeed(35, cfg), 340);
  assert.equal(computeSpeed(50, cfg), 340);
  assert.equal(computeSpeed(999, cfg), 340);
  assert.equal(computeSpeed(-3, cfg), 200);

  assert.equal(computeSpawnIntervalMs(0, cfg), 3000);
  assert.equal(computeSpawnIntervalMs(5, cfg), 2800);
  assert.equal(computeSpawnIntervalMs(10, cfg), 2600);
  assert.equal(computeSpawnIntervalMs(19, cfg), 2240);
  assert.equal(computeSpawnIntervalMs(20, cfg), 2200);
  assert.equal(computeSpawnIntervalMs(30, cfg), 1800);
  assert.equal(computeSpawnIntervalMs(44, cfg), 1250);
  assert.equal(computeSpawnIntervalMs(100, cfg), 1250);
  assert.equal(computeSpawnIntervalMs(-1, cfg), 3000);

  let prevSpeed = -Infinity;
  let prevInterval = Infinity;
  for (let score = 0; score <= 60; score += 1) {
    const speed = computeSpeed(score, cfg);
    const interval = computeSpawnIntervalMs(score, cfg);
    assert.ok(speed >= prevSpeed, `speed at ${score}`);
    assert.ok(interval <= prevInterval, `interval at ${score}`);
    prevSpeed = speed;
    prevInterval = interval;
  }
});

test('游戏初始化、跳跃物理与落地，空中不可二段跳', () => {
  const { engine } = makeEngine();
  const initial = engine.getState();
  assert.equal(initial.running, false);
  assert.equal(initial.score, 0);
  assert.equal(initial.elapsedMs, 0);
  assert.equal(initial.player.onGround, true);
  assert.equal(initial.player.vy, 0);
  assert.equal(initial.speed, 200);
  assert.equal(initial.spawnIntervalMs, 3000);
  assert.equal(engine.jump(), false);

  engine.start();
  freezeSpawn(engine);
  assert.equal(engine.getState().running, true);
  assert.equal(engine.jump(), true);
  assert.equal(engine.jump(), false);

  const groundTop = DEFAULT_GAME_CONFIG.groundY - DEFAULT_GAME_CONFIG.player.height;
  let minY = groundTop;
  let steps = 0;
  let landedAtMs = null;
  while (steps < 200) {
    const result = engine.update(16);
    steps += 1;
    minY = Math.min(minY, result.state.player.y);
    if (result.state.player.onGround) {
      landedAtMs = result.state.elapsedMs;
      break;
    }
  }
  assert.ok(landedAtMs !== null);
  assert.ok(landedAtMs > 900 && landedAtMs < 1150, `airtime ${landedAtMs}`);
  const peakHeight = groundTop - minY;
  assert.ok(peakHeight > 150 && peakHeight < 230, `peak ${peakHeight}`);
  assert.equal(engine.getState().player.y, groundTop);
  assert.equal(engine.getState().player.vy, 0);
  assert.equal(engine.jump(), true);
});

test('帧间隔钳制：超大 delta 按 50ms 处理，非正/非法 delta 不推进，非运行态不更新', () => {
  const { engine } = makeEngine();
  const idle = engine.update(16);
  assert.equal(idle.state.elapsedMs, 0);
  assert.equal(idle.gameOver, false);
  engine.start();
  freezeSpawn(engine);
  engine.update(10000);
  assert.equal(engine.getState().elapsedMs, 50);
  engine.update(500);
  assert.equal(engine.getState().elapsedMs, 100);
  engine.update(-100);
  engine.update(Number.NaN);
  engine.update(0);
  assert.equal(engine.getState().elapsedMs, 100);
});

test('计分：大鹅越过玩家 +1 分并生成递增 seq 事件，已通过不重复计分', () => {
  const occurredAt = '2026-12-15T10:00:00.000Z';
  const { engine } = makeEngine();
  engine.start();
  freezeSpawn(engine);
  const player = engine.getState().player;
  const gooseWidth = DEFAULT_GAME_CONFIG.goose.width;
  // 让大鹅从玩家上方飞过（y=0），只验证“越过计分”逻辑而不触发碰撞
  pushGoose(engine, { x: player.x + player.width + 2, y: 0 });

  let collected = [];
  let guard = 0;
  while (collected.length === 0 && guard < 80) {
    const result = engine.update(16);
    collected = collected.concat(result.events);
    guard += 1;
    assert.equal(result.gameOver, false);
  }
  assert.equal(collected.length, 1);
  assert.deepEqual(collected[0], { seq: 1, scoreAfter: 1, occurredAt });
  assert.equal(engine.getState().score, 1);
  assert.equal(engine.getState().geese[0].passed, true);
  assert.ok(engine.getState().geese[0].x + gooseWidth < engine.getState().player.x);

  for (let i = 0; i < 5; i += 1) {
    const result = engine.update(16);
    assert.equal(result.events.length, 0);
    assert.equal(result.gameOver, false);
  }
  assert.equal(engine.getState().score, 1);

  pushGoose(engine, { x: engine.getState().player.x + engine.getState().player.width + 1, y: 0 });
  let second = [];
  guard = 0;
  while (second.length === 0 && guard < 80) {
    const result = engine.update(16);
    second = second.concat(result.events);
    guard += 1;
  }
  assert.deepEqual(second, [{ seq: 2, scoreAfter: 2, occurredAt }]);
  assert.equal(engine.getState().score, 2);
});

test('计分：随分数提升更新速度与生成间隔', () => {
  const { engine } = makeEngine();
  engine.start();
  freezeSpawn(engine);
  engine.score = 20;
  assert.equal(engine.getState().speed, 280);
  assert.equal(engine.getState().spawnIntervalMs, 2200);
  engine.score = 50;
  assert.equal(engine.getState().speed, 340);
  assert.equal(engine.getState().spawnIntervalMs, 1250);
});

test('碰撞结束：贴地撞鹅立即结束且状态冻结', () => {
  const { engine } = makeEngine();
  engine.start();
  freezeSpawn(engine);
  const player = engine.getState().player;
  pushGoose(engine, { x: player.x + player.width - 10 });
  const result = engine.update(16);
  assert.equal(result.gameOver, true);
  assert.equal(result.state.running, false);
  assert.equal(engine.getState().running, false);
  const frozenX = engine.getState().geese[0].x;
  const frozenElapsed = engine.getState().elapsedMs;
  const after = engine.update(16);
  assert.equal(after.gameOver, false);
  assert.equal(after.events.length, 0);
  assert.equal(engine.getState().geese[0].x, frozenX);
  assert.equal(engine.getState().elapsedMs, frozenElapsed);
  assert.equal(engine.jump(), false);
});

test('矩形相交判定：接触边界不算碰撞', () => {
  const a = { x: 0, y: 0, width: 10, height: 10 };
  assert.equal(rectsIntersect(a, { x: 10, y: 0, width: 10, height: 10 }), false);
  assert.equal(rectsIntersect(a, { x: 0, y: 10, width: 10, height: 10 }), false);
  assert.equal(rectsIntersect(a, { x: 9, y: 0, width: 10, height: 10 }), true);
  assert.equal(rectsIntersect(a, { x: 0, y: 9, width: 10, height: 10 }), true);
  assert.equal(rectsIntersect(a, { x: -10, y: -10, width: 10, height: 10 }), false);
});

test('自动操作循环：持续跳跃可得分并产生连续事件序列', () => {
  const { engine } = makeEngine();
  engine.start();
  let totalEvents = [];
  let steps = 0;
  while (steps < 3000) {
    const state = engine.getState();
    if (!state.running) break;
    const minJumpX = state.player.x + state.player.width + Math.ceil(0.1 * state.speed);
    const threat = state.geese.find((g) => !g.passed && g.x >= minJumpX && g.x <= minJumpX + 30);
    if (threat && state.player.onGround) engine.jump();
    const result = engine.update(16);
    totalEvents = totalEvents.concat(result.events);
    steps += 1;
    if (totalEvents.length >= 3) break;
  }
  assert.ok(totalEvents.length >= 3, `events ${totalEvents.length}`);
  assert.deepEqual(totalEvents.map((e) => e.seq), totalEvents.map((_, i) => i + 1));
  assert.ok(totalEvents.every((e) => e.scoreAfter === e.seq && !Number.isNaN(Date.parse(e.occurredAt))));
  assert.equal(engine.getState().score, totalEvents.length);
});

test('单局节奏回归：19 分耗时约 1 分钟且高分段仍可稳定躲避', () => {
  const cfg = DEFAULT_GAME_CONFIG;
  const airtimeMs = (2 * cfg.jumpVelocity / cfg.gravity) * 1000;
  const worstSpawnIntervalMs = computeSpawnIntervalMs(10000, cfg) * 0.85;
  assert.ok(worstSpawnIntervalMs > airtimeMs, `min spawn interval ${worstSpawnIntervalMs}ms must exceed jump airtime ${airtimeMs}ms`);

  const engine = new GameEngine({ config: cfg, rng: () => 0.5 });
  engine.start();
  let timeAt19 = null;
  let steps = 0;
  while (engine.running && engine.score < 30 && steps < 20000) {
    const state = engine.getState();
    const minJumpX = state.player.x + state.player.width + Math.ceil(0.1 * state.speed);
    const threat = state.geese.find((g) => !g.passed && g.x >= minJumpX && g.x <= minJumpX + 30);
    if (threat && state.player.onGround) engine.jump();
    const result = engine.update(16);
    steps += 1;
    for (const event of result.events) {
      if (event.scoreAfter === 19 && timeAt19 === null) timeAt19 = result.state.elapsedMs;
    }
    if (result.gameOver) break;
  }
  assert.equal(engine.getState().running, true, '按节奏起跳的玩家应能通过 19 分并继续存活到 30 分');
  assert.ok(engine.score >= 30, `score should reach 30, got ${engine.score}`);
  assert.ok(timeAt19 !== null, 'should reach score 19');
  assert.ok(timeAt19 >= 45000 && timeAt19 <= 70000, `time to score 19 should be 45-70s, got ${timeAt19}ms`);
});
