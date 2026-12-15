-- 电瓶车躲大鹅 Schema v1（与 system-design.md §7.1 保持一致）

CREATE TABLE IF NOT EXISTS rounds (
  id                TEXT PRIMARY KEY,
  nickname          TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('in_progress','ended','interrupted')),
  started_at        TEXT NOT NULL,
  ended_at          TEXT,
  duration_seconds  INTEGER,
  final_score       INTEGER,
  last_seq          INTEGER NOT NULL DEFAULT 0,
  updated_at        TEXT NOT NULL,
  CHECK (status <> 'ended' OR (ended_at IS NOT NULL AND duration_seconds IS NOT NULL AND final_score IS NOT NULL)),
  CHECK (final_score IS NULL OR final_score >= 0),
  CHECK (duration_seconds IS NULL OR duration_seconds >= 0)
);

CREATE INDEX IF NOT EXISTS idx_rounds_leaderboard
  ON rounds(status, nickname, final_score DESC, ended_at ASC);

CREATE INDEX IF NOT EXISTS idx_rounds_started
  ON rounds(started_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS score_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id     TEXT NOT NULL REFERENCES rounds(id),
  seq          INTEGER NOT NULL CHECK (seq >= 1),
  score_after  INTEGER NOT NULL CHECK (score_after >= 1),
  occurred_at  TEXT NOT NULL,
  recorded_at  TEXT NOT NULL,
  UNIQUE (round_id, seq)
);
