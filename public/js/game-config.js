export const DEFAULT_GAME_CONFIG = Object.freeze({
  width: 960,
  height: 540,
  groundY: 460,
  maxFrameDeltaMs: 50,
  player: Object.freeze({ x: 140, width: 64, height: 44 }),
  jumpVelocity: 760,
  gravity: 1500,
  goose: Object.freeze({ width: 54, height: 38 }),
  speed: Object.freeze({ base: 220, perScore: 12, max: 440 }),
  spawn: Object.freeze({ baseIntervalMs: 1700, perScoreMs: 40, minIntervalMs: 700 }),
});

export function computeSpeed(score, config = DEFAULT_GAME_CONFIG) {
  const value = Math.max(0, Number(score) || 0);
  const { base, perScore, max } = config.speed;
  return Math.min(max, Math.max(base, base + value * perScore));
}

export function computeSpawnIntervalMs(score, config = DEFAULT_GAME_CONFIG) {
  const value = Math.max(0, Number(score) || 0);
  const { baseIntervalMs, perScoreMs, minIntervalMs } = config.spawn;
  return Math.max(minIntervalMs, baseIntervalMs - value * perScoreMs);
}
