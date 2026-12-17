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

test('游戏初始化、跳跃物理与落地，默认最多 3 段连跳', () => {
  const { engine } = makeEngine();
  const initial = engine.getState();
  assert.equal(initial.running, false);
  assert.equal(initial.score, 0);
  assert.equal(initial.elapsedMs, 0);
  assert.equal(initial.player.onGround, true);
  assert.equal(initial.player.vy, 0);
  assert.equal(initial.player.jumpsUsed, 0);
  assert.equal(initial.speed, 200);
  assert.equal(initial.spawnIntervalMs, 3000);
  assert.equal(engine.jump(), false);

  engine.start();
  freezeSpawn(engine);
  assert.equal(engine.getState().running, true);
  assert.equal(engine.jump(), true);
  assert.equal(engine.getState().player.jumpsUsed, 1);
  assert.equal(engine.jump(), true);
  assert.equal(engine.getState().player.jumpsUsed, 2);
  assert.equal(engine.jump(), true);
  assert.equal(engine.getState().player.jumpsUsed, 3);
  assert.equal(engine.jump(), false);
  assert.equal(engine.getState().player.jumpsUsed, 3);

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
  assert.equal(engine.getState().player.jumpsUsed, 0);
  assert.equal(engine.jump(), true);
  assert.equal(engine.getState().player.jumpsUsed, 1);
});

test('多段跳：默认总 3 段，连续 3 次成功、第 4 次失败且状态不变（含空中下落中途）', () => {
  assert.equal(DEFAULT_GAME_CONFIG.maxJumps, 3);
  assert.equal(DEFAULT_GAME_CONFIG.jumpVelocity, 760);
  const { engine } = makeEngine();
  engine.start();
  freezeSpawn(engine);

  const results = [];
  for (let i = 0; i < 3; i += 1) {
    results.push(engine.jump());
    const player = engine.getState().player;
    assert.equal(player.jumpsUsed, i + 1);
    assert.equal(player.vy, -DEFAULT_GAME_CONFIG.jumpVelocity);
    assert.equal(player.onGround, false);
  }
  assert.deepEqual(results, [true, true, true]);

  const exhausted = engine.getState().player;
  assert.equal(engine.jump(), false, '第 4 次起跳应返回 false');
  assert.deepEqual(engine.getState().player, exhausted, '段数用尽后 vy/y/onGround/jumpsUsed 不变');

  let falling = null;
  for (let i = 0; i < 200; i += 1) {
    const result = engine.update(16);
    assert.equal(result.gameOver, false);
    if (result.state.player.vy > 0 && result.state.player.onGround === false) {
      falling = result.state.player;
      break;
    }
  }
  assert.ok(falling !== null, '应能推进到空中下落阶段');
  assert.equal(engine.jump(), false, '空中下落中途第 4 次起跳仍应返回 false');
  const after = engine.getState().player;
  assert.equal(after.vy, falling.vy);
  assert.equal(after.y, falling.y);
  assert.equal(after.onGround, falling.onGround);
  assert.equal(after.jumpsUsed, falling.jumpsUsed);
  assert.deepEqual(after, falling);
});

test('多段跳：落地重置段数后可再次完成 3 段跳', () => {
  const { engine } = makeEngine();
  engine.start();
  freezeSpawn(engine);
  assert.equal(engine.jump(), true);
  assert.equal(engine.jump(), true);
  assert.equal(engine.jump(), true);
  assert.equal(engine.jump(), false);

  let landed = null;
  for (let i = 0; i < 200; i += 1) {
    const result = engine.update(16);
    assert.equal(result.gameOver, false);
    if (result.state.player.onGround) {
      landed = result.state.player;
      break;
    }
  }
  assert.ok(landed !== null, '3 段用尽后应落地');
  assert.equal(landed.vy, 0);
  assert.equal(landed.jumpsUsed, 0);
  assert.equal(landed.y, DEFAULT_GAME_CONFIG.groundY - DEFAULT_GAME_CONFIG.player.height);

  assert.equal(engine.jump(), true);
  assert.equal(engine.getState().player.jumpsUsed, 1);
  assert.equal(engine.jump(), true);
  assert.equal(engine.getState().player.jumpsUsed, 2);
  assert.equal(engine.jump(), true);
  assert.equal(engine.getState().player.jumpsUsed, 3);
  assert.equal(engine.jump(), false);
});

test('多段跳：空中再跳将下落速度重置为 -jumpVelocity', () => {
  const { engine } = makeEngine();
  engine.start();
  freezeSpawn(engine);
  assert.equal(engine.jump(), true);

  let falling = false;
  for (let i = 0; i < 200 && !falling; i += 1) {
    const result = engine.update(16);
    assert.equal(result.gameOver, false);
    falling = result.state.player.vy > 0 && result.state.player.onGround === false;
  }
  assert.ok(falling, '应进入空中下落阶段');
  assert.ok(engine.getState().player.vy > 0);

  assert.equal(engine.jump(), true);
  assert.equal(engine.getState().player.vy, -DEFAULT_GAME_CONFIG.jumpVelocity);
  assert.equal(engine.getState().player.jumpsUsed, 2);

  falling = false;
  for (let i = 0; i < 200 && !falling; i += 1) {
    const result = engine.update(16);
    assert.equal(result.gameOver, false);
    falling = result.state.player.vy > 0 && result.state.player.onGround === false;
  }
  assert.ok(falling, '应再次进入空中下落阶段');
  assert.equal(engine.jump(), true);
  assert.equal(engine.getState().player.vy, -DEFAULT_GAME_CONFIG.jumpVelocity);
  assert.equal(engine.getState().player.jumpsUsed, 3);
  assert.equal(engine.jump(), false);
});

test('多段跳：maxJumps 可配置生效（2 段与 5 段）', () => {
  assert.equal(DEFAULT_GAME_CONFIG.maxJumps, 3);

  const { engine: two } = makeEngine({ config: { ...DEFAULT_GAME_CONFIG, maxJumps: 2 } });
  two.start();
  freezeSpawn(two);
  const twoResults = [two.jump(), two.jump(), two.jump()];
  assert.deepEqual(twoResults, [true, true, false]);
  assert.equal(two.getState().player.jumpsUsed, 2);

  const { engine: five } = makeEngine({ config: { ...DEFAULT_GAME_CONFIG, maxJumps: 5 } });
  five.start();
  freezeSpawn(five);
  const fiveResults = [];
  for (let i = 0; i < 5; i += 1) {
    fiveResults.push(five.jump());
    assert.equal(five.getState().player.jumpsUsed, i + 1);
    assert.equal(five.getState().player.vy, -DEFAULT_GAME_CONFIG.jumpVelocity);
  }
  assert.deepEqual(fiveResults, [true, true, true, true, true]);
  assert.equal(five.getState().player.jumpsUsed, 5);
  assert.equal(five.jump(), false);
  assert.equal(five.getState().player.jumpsUsed, 5);
});

test('多段跳：reset()/start() 归零 jumpsUsed，非运行态与碰撞结束后不可跳', () => {
  const { engine } = makeEngine();
  assert.equal(engine.getState().player.jumpsUsed, 0);
  assert.equal(engine.jump(), false, '开局前 jump() 应返回 false');

  engine.start();
  freezeSpawn(engine);
  assert.equal(engine.getState().player.jumpsUsed, 0);
  assert.equal(engine.jump(), true);
  assert.equal(engine.getState().player.jumpsUsed, 1);

  engine.reset();
  assert.equal(engine.getState().running, false);
  assert.equal(engine.getState().player.jumpsUsed, 0);
  assert.equal(engine.jump(), false, 'reset 后非运行态 jump() 应返回 false');
  assert.equal(engine.getState().player.jumpsUsed, 0);

  engine.start();
  freezeSpawn(engine);
  assert.equal(engine.getState().player.jumpsUsed, 0);
  assert.equal(engine.jump(), true);
  assert.equal(engine.getState().player.jumpsUsed, 1);

  const player = engine.getState().player;
  pushGoose(engine, { x: player.x + player.width - 10 });
  const result = engine.update(16);
  assert.equal(result.gameOver, true);
  assert.equal(engine.getState().running, false);
  const frozen = engine.getState().player;
  assert.equal(engine.jump(), false, '碰撞结束后 jump() 应返回 false');
  assert.deepEqual(engine.getState().player, frozen);
  assert.equal(engine.getState().player.jumpsUsed, frozen.jumpsUsed);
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

function makeDegenerateSpawnConfig(spawn) {
  return {
    ...DEFAULT_GAME_CONFIG,
    speed: { base: 0, perScore: 0, max: 0 },
    spawn,
  };
}

test('退化配置回归（Issue #9）：生成间隔为 0/负数时 update() 有限返回、计时器恒正、单帧生成 ≤ 2', () => {
  const variants = [
    { baseIntervalMs: 3000, perScoreMs: 40, minIntervalMs: 0 },
    { baseIntervalMs: 3000, perScoreMs: 40, minIntervalMs: -1000 },
    { baseIntervalMs: -1000, perScoreMs: 40, minIntervalMs: -1000 },
  ];
  for (const spawn of variants) {
    const config = makeDegenerateSpawnConfig(spawn);
    const label = JSON.stringify(spawn);
    assert.ok(computeSpawnIntervalMs(100, config) <= 0, `precondition: interval at score 100 must be <= 0 for ${label}`);
    const { engine } = makeEngine({ config });
    engine.start();
    assert.ok(engine.spawnTimerMs > 0, `start() seed must be > 0 for ${label}`);
    engine.score = 100;

    let totalSpawned = 0;
    let maxSpawnedInFrame = 0;
    for (let frame = 0; frame < 300; frame += 1) {
      const before = engine.geese.length;
      const result = engine.update(frame % 3 === 0 ? 50 : 16);
      const spawned = result.state.geese.length - before;
      totalSpawned += spawned;
      maxSpawnedInFrame = Math.max(maxSpawnedInFrame, spawned);
      assert.equal(result.gameOver, false);
      assert.ok(engine.spawnTimerMs > 0, `spawnTimerMs must stay > 0 after frame ${frame} for ${label}`);
    }
    assert.ok(totalSpawned > 0, `degenerate config must still spawn geese for ${label}`);
    assert.ok(maxSpawnedInFrame <= 2, `at most 2 geese per frame, got ${maxSpawnedInFrame} for ${label}`);
    assert.ok(totalSpawned <= 600, `total spawned over 300 frames must be bounded, got ${totalSpawned} for ${label}`);
    assert.equal(engine.geese.length, totalSpawned, `speed 0 keeps every goose on screen for ${label}`);
  }
});

test('退化配置回归（Issue #9）：增量与 start() 种子下限恰为 maxFrameDeltaMs，边界帧恰好生成 2 只', () => {
  const clamp = DEFAULT_GAME_CONFIG.maxFrameDeltaMs;
  const config = makeDegenerateSpawnConfig({ baseIntervalMs: -1000, perScoreMs: 40, minIntervalMs: -1000 });
  assert.equal(computeSpawnIntervalMs(0, config), -1000);
  const { engine } = makeEngine({ config });
  engine.start();
  assert.equal(engine.spawnTimerMs, clamp, 'start() seed clamped to maxFrameDeltaMs');

  engine.score = 100;
  engine.spawnTimerMs = 0;
  engine.spawnGoose();
  assert.equal(engine.spawnTimerMs, clamp, 'spawn increment clamped to maxFrameDeltaMs');

  engine.geese.length = 0;
  engine.spawnTimerMs = 0;
  const boundary = engine.update(clamp);
  assert.equal(boundary.state.geese.length, 2, 'timer 0 and dt = maxFrameDeltaMs exhausts exactly two iterations');
  assert.equal(engine.spawnTimerMs, clamp);
});

test('默认配置不受 Issue #9 钳制影响：生成增量与 start() 种子保持原值', () => {
  const { engine } = makeEngine();
  engine.start();
  assert.equal(engine.spawnTimerMs, 3000 * 0.5);

  engine.spawnTimerMs = 0;
  engine.spawnGoose();
  assert.equal(engine.spawnTimerMs, 3000);

  engine.score = 100;
  engine.spawnTimerMs = 0;
  engine.spawnGoose();
  assert.equal(engine.spawnTimerMs, 1250);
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
