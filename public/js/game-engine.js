import { DEFAULT_GAME_CONFIG, computeSpawnIntervalMs, computeSpeed } from './game-config.js';

export function rectsIntersect(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

export class GameEngine {
  constructor({ config = DEFAULT_GAME_CONFIG, rng = Math.random, now = () => new Date() } = {}) {
    this.config = config;
    this.rng = rng;
    this.now = now;
    this.reset();
  }

  reset() {
    const { player, groundY } = this.config;
    this.running = false;
    this.score = 0;
    this.elapsedMs = 0;
    this.player = {
      x: player.x,
      y: groundY - player.height,
      width: player.width,
      height: player.height,
      vy: 0,
      onGround: true,
      jumpsUsed: 0,
    };
    this.geese = [];
    this.spawnTimerMs = 0;
    this.nextGooseId = 1;
  }

  start() {
    this.reset();
    this.running = true;
    this.spawnTimerMs = Math.max(computeSpawnIntervalMs(0, this.config) * 0.5, this.config.maxFrameDeltaMs);
    return this.getState();
  }

  jump() {
    if (!this.running) return false;
    if (this.player.jumpsUsed >= this.config.maxJumps) return false;
    this.player.jumpsUsed += 1;
    this.player.vy = -this.config.jumpVelocity;
    this.player.onGround = false;
    return true;
  }

  spawnGoose() {
    const { width, groundY, goose } = this.config;
    const variant = this.rng() < 0.5 ? 'normal' : 'big';
    this.geese.push({
      id: this.nextGooseId,
      x: width + 20,
      y: groundY - goose.height,
      width: goose.width,
      height: goose.height,
      passed: false,
      variant,
    });
    this.nextGooseId += 1;
    const baseInterval = computeSpawnIntervalMs(this.score, this.config);
    // 增量下限 = 单帧最大扣减，保证 update() 的 while 循环每帧最多 2 次迭代（Issue #9）
    this.spawnTimerMs += Math.max(baseInterval * (0.85 + this.rng() * 0.3), this.config.maxFrameDeltaMs);
  }

  update(deltaMs) {
    const events = [];
    if (!this.running) {
      return { events, gameOver: false, state: this.getState() };
    }
    const config = this.config;
    const safeDelta = Number.isFinite(deltaMs) ? deltaMs : 0;
    const dt = Math.min(Math.max(safeDelta, 0), config.maxFrameDeltaMs);
    if (dt === 0) {
      return { events, gameOver: false, state: this.getState() };
    }
    this.elapsedMs += dt;
    const speed = computeSpeed(this.score, config);
    const player = this.player;

    if (!player.onGround) {
      player.vy += config.gravity * (dt / 1000);
      player.y += player.vy * (dt / 1000);
      const groundTop = config.groundY - player.height;
      if (player.y >= groundTop) {
        player.y = groundTop;
        player.vy = 0;
        player.onGround = true;
        player.jumpsUsed = 0;
      }
    }

    this.spawnTimerMs -= dt;
    while (this.spawnTimerMs <= 0) {
      this.spawnGoose();
    }

    const step = speed * (dt / 1000);
    for (const goose of this.geese) {
      goose.x -= step;
    }

    for (const goose of this.geese) {
      if (!goose.passed && goose.x + goose.width < player.x) {
        goose.passed = true;
        this.score += 1;
        events.push({ seq: this.score, scoreAfter: this.score, occurredAt: this.now().toISOString() });
      }
    }

    let gameOver = false;
    for (const goose of this.geese) {
      if (rectsIntersect(player, goose)) {
        gameOver = true;
        break;
      }
    }
    if (gameOver) {
      this.running = false;
    } else {
      this.geese = this.geese.filter((goose) => goose.x + goose.width > -100);
    }
    return { events, gameOver, state: this.getState() };
  }

  getState() {
    return {
      running: this.running,
      score: this.score,
      elapsedMs: this.elapsedMs,
      speed: computeSpeed(this.score, this.config),
      spawnIntervalMs: computeSpawnIntervalMs(this.score, this.config),
      player: { ...this.player },
      geese: this.geese.map((goose) => ({ ...goose })),
    };
  }
}
