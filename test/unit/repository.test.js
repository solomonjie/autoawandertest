import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Repository } from '../../src/server/repository.js';

const schemaPath = path.resolve('schema.sql');

function tempDbPath(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ebg-repo-'));
  return { dir, dbPath: path.join(dir, `${name}.db`) };
}

test('Schema 初始化：WAL、user_version 与基础读写', () => {
  const { dir, dbPath } = tempDbPath('init');
  const repo = Repository.open({ dbPath, schemaPath });
  try {
    const journal = repo.db.prepare('PRAGMA journal_mode').get();
    assert.equal(String(journal.journal_mode).toLowerCase(), 'wal');
    const version = repo.db.prepare('PRAGMA user_version').get();
    assert.equal(Number(version.user_version), 1);
    const fk = repo.db.prepare('PRAGMA foreign_keys').get();
    assert.equal(Number(fk.foreign_keys), 1);

    const now = '2026-12-15T10:00:00.000Z';
    repo.insertRound({ roundId: 'r1', nickname: '小明', status: 'in_progress', startedAt: now, updatedAt: now });
    const round = repo.findRoundById('r1');
    assert.equal(round.roundId, 'r1');
    assert.equal(round.nickname, '小明');
    assert.equal(round.status, 'in_progress');
    assert.equal(round.endedAt, null);
    assert.equal(round.durationSeconds, null);
    assert.equal(round.finalScore, null);
    assert.equal(round.lastSeq, 0);
  } finally {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('约束：唯一(round_id, seq)、CHECK 与返回值映射', () => {
  const { dir, dbPath } = tempDbPath('constraints');
  const repo = Repository.open({ dbPath, schemaPath });
  try {
    const now = '2026-12-15T10:00:00.000Z';
    repo.insertRound({ roundId: 'r1', nickname: 'Alice', status: 'in_progress', startedAt: now, updatedAt: now });
    repo.insertScoreEvent({ roundId: 'r1', seq: 1, scoreAfter: 1, occurredAt: now, recordedAt: now });
    assert.throws(() =>
      repo.insertScoreEvent({ roundId: 'r1', seq: 1, scoreAfter: 1, occurredAt: now, recordedAt: now })
    );
    assert.equal(repo.findRoundById('r1').lastSeq, 1);
    assert.deepEqual(repo.listScoreEvents('r1'), [
      { seq: 1, scoreAfter: 1, occurredAt: now, recordedAt: now },
    ]);

    assert.throws(() => repo.insertScoreEvent({ roundId: 'missing', seq: 1, scoreAfter: 1, occurredAt: now, recordedAt: now }));

    assert.throws(() =>
      repo.db
        .prepare(
          "INSERT INTO rounds (id, nickname, status, started_at, updated_at) VALUES ('bad-ended', 'x', 'ended', ?, ?)"
        )
        .run(now, now)
    );
    assert.throws(() =>
      repo.db
        .prepare(
          "INSERT INTO rounds (id, nickname, status, started_at, ended_at, duration_seconds, final_score, updated_at) VALUES ('neg', 'x', 'ended', ?, ?, 1, -1, ?)"
        )
        .run(now, now, now)
    );
    assert.throws(() => repo.db.prepare("UPDATE rounds SET status = 'bogus' WHERE id = 'r1'").run());
  } finally {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('事务回滚与持久化（关闭重开后数据仍在）', () => {
  const { dir, dbPath } = tempDbPath('persist');
  const now = '2026-12-15T10:00:00.000Z';
  let repo = Repository.open({ dbPath, schemaPath });
  try {
    repo.insertRound({ roundId: 'keep', nickname: '保留', status: 'in_progress', startedAt: now, updatedAt: now });
    assert.throws(() =>
      repo.transaction(() => {
        repo.insertRound({ roundId: 'rollback', nickname: '回滚', status: 'in_progress', startedAt: now, updatedAt: now });
        throw new Error('boom');
      })
    );
    assert.equal(repo.findRoundById('rollback'), undefined);
    assert.ok(repo.findRoundById('keep'));
    repo.insertScoreEvent({ roundId: 'keep', seq: 1, scoreAfter: 1, occurredAt: now, recordedAt: now });
    repo.finishRound({
      roundId: 'keep',
      endedAt: '2026-12-15T10:00:05.000Z',
      durationSeconds: 5,
      finalScore: 1,
      lastSeq: 1,
      updatedAt: '2026-12-15T10:00:05.000Z',
    });
    repo.close();

    repo = Repository.open({ dbPath, schemaPath });
    const round = repo.findRoundById('keep');
    assert.equal(round.status, 'ended');
    assert.equal(round.finalScore, 1);
    assert.equal(round.durationSeconds, 5);
    assert.equal(round.endedAt, '2026-12-15T10:00:05.000Z');
    assert.equal(repo.listScoreEvents('keep').length, 1);
  } finally {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
