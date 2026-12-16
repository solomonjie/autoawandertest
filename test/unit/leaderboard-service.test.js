import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LeaderboardService } from '../../src/server/leaderboard-service.js';
import { Repository } from '../../src/server/repository.js';

const schemaPath = path.resolve('schema.sql');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ebg-lb-'));
  const repo = Repository.open({ dbPath: path.join(dir, 'app.db'), schemaPath });
  const service = new LeaderboardService({ repository: repo, clock: () => new Date('2026-12-15T12:00:00.000Z') });
  const insertEnded = ({ id, nickname, score, endedAt }) => {
    repo.db
      .prepare(
        "INSERT INTO rounds (id, nickname, status, started_at, ended_at, duration_seconds, final_score, last_seq, updated_at) VALUES (?, ?, 'ended', ?, ?, 1, ?, ?, ?)"
      )
      .run(id, nickname, endedAt, endedAt, score, score, endedAt);
  };
  const insertRound = ({ id, nickname, status, startedAt, endedAt = null }) => {
    repo.db
      .prepare('INSERT INTO rounds (id, nickname, status, started_at, ended_at, duration_seconds, final_score, last_seq, updated_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, 0, ?)')
      .run(id, nickname, status, startedAt, endedAt, startedAt);
  };
  const cleanup = () => {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  };
  return { repo, service, insertEnded, insertRound, cleanup };
}

test('空榜返回空列表与 generatedAt', () => {
  const { service, cleanup } = setup();
  try {
    assert.deepEqual(service.getLeaderboard(), {
      generatedAt: '2026-12-15T12:00:00.000Z',
      items: [],
    });
  } finally {
    cleanup();
  }
});

test('仅 ended 参与：in_progress 与 interrupted 被排除', () => {
  const { service, insertEnded, insertRound, cleanup } = setup();
  try {
    insertRound({ id: 'inprog', nickname: '进行中', status: 'in_progress', startedAt: '2026-12-15T10:00:00.000Z' });
    insertRound({ id: 'interrupted', nickname: '中断者', status: 'interrupted', startedAt: '2026-12-15T10:00:01.000Z', endedAt: '2026-12-15T10:00:02.000Z' });
    insertEnded({ id: 'e1', nickname: '正常', score: 3, endedAt: '2026-12-15T10:00:03.000Z' });

    const { items } = service.getLeaderboard();
    assert.deepEqual(items, [
      { rank: 1, nickname: '正常', highestScore: 3, achievedAt: '2026-12-15T10:00:03.000Z' },
    ]);
  } finally {
    cleanup();
  }
});

test('同名合并取历史最高分，达成时间为最高分对局结束时间', () => {
  const { service, insertEnded, cleanup } = setup();
  try {
    insertEnded({ id: 'a1', nickname: '小明', score: 4, endedAt: '2026-12-15T10:00:01.000Z' });
    insertEnded({ id: 'a2', nickname: '小明', score: 9, endedAt: '2026-12-15T10:00:05.000Z' });
    insertEnded({ id: 'a3', nickname: '小明', score: 6, endedAt: '2026-12-15T10:00:09.000Z' });
    insertEnded({ id: 'b1', nickname: 'Alice', score: 7, endedAt: '2026-12-15T10:00:02.000Z' });

    const { items } = service.getLeaderboard();
    assert.deepEqual(items, [
      { rank: 1, nickname: '小明', highestScore: 9, achievedAt: '2026-12-15T10:00:05.000Z' },
      { rank: 2, nickname: 'Alice', highestScore: 7, achievedAt: '2026-12-15T10:00:02.000Z' },
    ]);
  } finally {
    cleanup();
  }
});

test('同分取同玩家最早达成；跨玩家同分先达成者排前；完全并列按昵称升序', () => {
  const { service, insertEnded, cleanup } = setup();
  try {
    insertEnded({ id: 'p1', nickname: '丙', score: 10, endedAt: '2026-12-15T10:00:20.000Z' });
    insertEnded({ id: 'p2', nickname: '丙', score: 10, endedAt: '2026-12-15T10:00:10.000Z' });
    insertEnded({ id: 'p3', nickname: '乙', score: 10, endedAt: '2026-12-15T10:00:15.000Z' });
    insertEnded({ id: 'p4', nickname: '甲', score: 8, endedAt: '2026-12-15T10:00:01.000Z' });
    insertEnded({ id: 't1', nickname: 'B-玩家', score: 5, endedAt: '2026-12-15T10:00:30.000Z' });
    insertEnded({ id: 't2', nickname: 'A-玩家', score: 5, endedAt: '2026-12-15T10:00:30.000Z' });

    const { items } = service.getLeaderboard();
    assert.deepEqual(
      items.map((item) => ({ rank: item.rank, nickname: item.nickname, highestScore: item.highestScore, achievedAt: item.achievedAt })),
      [
        { rank: 1, nickname: '丙', highestScore: 10, achievedAt: '2026-12-15T10:00:10.000Z' },
        { rank: 2, nickname: '乙', highestScore: 10, achievedAt: '2026-12-15T10:00:15.000Z' },
        { rank: 3, nickname: '甲', highestScore: 8, achievedAt: '2026-12-15T10:00:01.000Z' },
        { rank: 4, nickname: 'A-玩家', highestScore: 5, achievedAt: '2026-12-15T10:00:30.000Z' },
        { rank: 5, nickname: 'B-玩家', highestScore: 5, achievedAt: '2026-12-15T10:00:30.000Z' },
      ]
    );
  } finally {
    cleanup();
  }
});

test('Top 10 截断与不足 10 名全部展示', () => {
  const { service, insertEnded, cleanup } = setup();
  try {
    for (let i = 1; i <= 12; i += 1) {
      insertEnded({
        id: `r-${i}`,
        nickname: `玩家${String(i).padStart(2, '0')}`,
        score: i,
        endedAt: `2026-12-15T10:00:${String(i).padStart(2, '0')}.000Z`,
      });
    }
    const { items } = service.getLeaderboard();
    assert.equal(items.length, 10);
    assert.deepEqual(items.map((item) => item.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.equal(items[0].nickname, '玩家12');
    assert.equal(items[0].highestScore, 12);
    assert.equal(items[9].nickname, '玩家03');
    assert.equal(items[9].highestScore, 3);
  } finally {
    cleanup();
  }
});
