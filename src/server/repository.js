import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LEADERBOARD_LIMIT, SCHEMA_VERSION } from './config.js';

function mapRound(row) {
  if (!row) return undefined;
  return {
    roundId: row.id,
    nickname: row.nickname,
    status: row.status,
    startedAt: row.started_at,
    endedAt: row.ended_at ?? null,
    durationSeconds: row.duration_seconds ?? null,
    finalScore: row.final_score ?? null,
    lastSeq: row.last_seq,
    updatedAt: row.updated_at,
  };
}

function mapEvent(row) {
  if (!row) return undefined;
  return {
    seq: row.seq,
    scoreAfter: row.score_after,
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
  };
}

export class Repository {
  constructor(db) {
    this.db = db;
  }

  static open({ dbPath, schemaPath }) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA synchronous = NORMAL;');
    const schema = fs.readFileSync(schemaPath, 'utf8');
    db.exec(schema);
    const versionRow = db.prepare('PRAGMA user_version').get();
    if (!versionRow || Number(versionRow.user_version) === 0) {
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
    }
    return new Repository(db);
  }

  close() {
    this.db.close();
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // 事务已回滚或连接关闭时忽略
      }
      throw error;
    }
  }

  insertRound({ roundId, nickname, status, startedAt, updatedAt }) {
    this.db
      .prepare('INSERT INTO rounds (id, nickname, status, started_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(roundId, nickname, status, startedAt, updatedAt);
  }

  findRoundById(roundId) {
    return mapRound(this.db.prepare('SELECT * FROM rounds WHERE id = ?').get(roundId));
  }

  findScoreEvent(roundId, seq) {
    const row = this.db
      .prepare('SELECT seq, score_after, occurred_at, recorded_at FROM score_events WHERE round_id = ? AND seq = ?')
      .get(roundId, seq);
    return mapEvent(row);
  }

  listScoreEvents(roundId) {
    return this.db
      .prepare('SELECT seq, score_after, occurred_at, recorded_at FROM score_events WHERE round_id = ? ORDER BY seq ASC')
      .all(roundId)
      .map(mapEvent);
  }

  insertScoreEvent({ roundId, seq, scoreAfter, occurredAt, recordedAt }) {
    this.db
      .prepare('INSERT INTO score_events (round_id, seq, score_after, occurred_at, recorded_at) VALUES (?, ?, ?, ?, ?)')
      .run(roundId, seq, scoreAfter, occurredAt, recordedAt);
    this.db
      .prepare("UPDATE rounds SET last_seq = ?, updated_at = ? WHERE id = ? AND status = 'in_progress'")
      .run(seq, recordedAt, roundId);
  }

  finishRound({ roundId, endedAt, durationSeconds, finalScore, lastSeq, updatedAt }) {
    const info = this.db
      .prepare(
        "UPDATE rounds SET status = 'ended', ended_at = ?, duration_seconds = ?, final_score = ?, last_seq = ?, updated_at = ? WHERE id = ? AND status = 'in_progress'"
      )
      .run(endedAt, durationSeconds, finalScore, lastSeq, updatedAt, roundId);
    return Number(info.changes);
  }

  interruptRound({ roundId, endedAt, updatedAt }) {
    const info = this.db
      .prepare("UPDATE rounds SET status = 'interrupted', ended_at = ?, updated_at = ? WHERE id = ? AND status = 'in_progress'")
      .run(endedAt, updatedAt, roundId);
    return Number(info.changes);
  }

  listRounds({ status, nickname, limit, cursor }) {
    const where = [];
    const params = [];
    if (status) {
      where.push('status = ?');
      params.push(status);
    }
    if (nickname !== undefined) {
      where.push('nickname = ?');
      params.push(nickname);
    }
    if (cursor) {
      where.push('(started_at < ? OR (started_at = ? AND id < ?))');
      params.push(cursor.startedAt, cursor.startedAt, cursor.roundId);
    }
    const clause = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '';
    const sql = `SELECT id, nickname, status, started_at, ended_at, duration_seconds, final_score, last_seq FROM rounds${clause} ORDER BY started_at DESC, id DESC LIMIT ?`;
    return this.db
      .prepare(sql)
      .all(...params, limit)
      .map(mapRound);
  }

  queryLeaderboard(limit = LEADERBOARD_LIMIT) {
    const rows = this.db
      .prepare(
        `WITH ranked AS (
           SELECT
             nickname,
             final_score,
             ended_at,
             ROW_NUMBER() OVER (
               PARTITION BY nickname
               ORDER BY final_score DESC, ended_at ASC, id ASC
             ) AS rn
           FROM rounds
           WHERE status = 'ended'
         )
         SELECT nickname, final_score AS highest_score, ended_at AS achieved_at
         FROM ranked
         WHERE rn = 1
         ORDER BY highest_score DESC, achieved_at ASC, nickname ASC
         LIMIT ?`
      )
      .all(limit);
    return rows.map((row) => ({
      nickname: row.nickname,
      highestScore: row.highest_score,
      achievedAt: row.achieved_at,
    }));
  }

  ping() {
    return this.db.prepare('SELECT 1 AS ok').get();
  }
}
