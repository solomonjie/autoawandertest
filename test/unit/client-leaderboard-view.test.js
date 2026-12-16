import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLeaderboardRows,
  formatAchievedAt,
  renderLeaderboard,
} from '../../public/js/leaderboard-view.js';

function createFakeDocument() {
  function createElement(tag) {
    return {
      tagName: tag.toUpperCase(),
      children: [],
      parentNode: null,
      className: '',
      colSpan: 1,
      _text: '',
      get firstChild() {
        return this.children[0] ?? null;
      },
      appendChild(child) {
        this.children.push(child);
        child.parentNode = this;
        return child;
      },
      removeChild(child) {
        const index = this.children.indexOf(child);
        if (index >= 0) this.children.splice(index, 1);
        return child;
      },
      get textContent() {
        if (this.children.length === 0) return this._text;
        return this.children.map((c) => c.textContent).join('');
      },
      set textContent(value) {
        this._text = String(value);
        this.children = [];
      },
      set innerHTML(_value) {
        throw new Error('renderLeaderboard must not use innerHTML');
      },
    };
  }
  return { createElement };
}

test('buildLeaderboardRows：空数据与字段字符串化', () => {
  assert.deepEqual(buildLeaderboardRows([]), []);
  assert.deepEqual(buildLeaderboardRows(null), []);
  assert.deepEqual(buildLeaderboardRows(undefined), []);
  const rows = buildLeaderboardRows([
    { rank: 1, nickname: '小明', highestScore: 9, achievedAt: '2026-12-15T10:00:05.000Z' },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].rank, '1');
  assert.equal(rows[0].nickname, '小明');
  assert.equal(rows[0].highestScore, '9');
  assert.equal(typeof rows[0].achievedAt, 'string');
  assert.notEqual(rows[0].achievedAt, '2026-12-15T10:00:05.000Z');
  assert.ok(rows[0].achievedAt.length > 0);
});

test('formatAchievedAt：非法时间回退原文', () => {
  assert.equal(formatAchievedAt('not-a-date'), 'not-a-date');
  assert.equal(formatAchievedAt(''), '');
  assert.equal(formatAchievedAt(null), '');
  const formatted = formatAchievedAt('2026-12-15T10:00:05.000Z');
  assert.equal(typeof formatted, 'string');
  assert.ok(formatted.length >= 10);
  assert.ok(formatted.includes('2026'));
});

test('renderLeaderboard：仅用 textContent 渲染，XSS 昵称按纯文本展示', () => {
  const doc = createFakeDocument();
  const tbody = doc.createElement('tbody');
  const items = [
    { rank: 1, nickname: '<img src=x onerror=alert(1)>', highestScore: 12, achievedAt: '2026-12-15T10:00:05.000Z' },
    { rank: 2, nickname: 'A&B<玩家>', highestScore: 8, achievedAt: '2026-12-15T10:00:01.000Z' },
  ];
  renderLeaderboard(tbody, items, doc);
  assert.equal(tbody.children.length, 2);
  const firstRow = tbody.children[0];
  assert.equal(firstRow.tagName, 'TR');
  assert.equal(firstRow.children.length, 4);
  assert.equal(firstRow.children[0].textContent, '1');
  assert.equal(firstRow.children[1].textContent, '<img src=x onerror=alert(1)>');
  assert.equal(firstRow.children[1].className, 'nickname-cell');
  assert.equal(firstRow.children[2].textContent, '12');
  assert.ok(firstRow.children[3].textContent.length > 0);
  assert.equal(firstRow.children[1].children.length, 0);
  assert.equal(tbody.children[1].children[1].textContent, 'A&B<玩家>');

  const reRendered = [
    { rank: 1, nickname: '新玩家', highestScore: 20, achievedAt: '2026-12-15T11:00:00.000Z' },
  ];
  renderLeaderboard(tbody, reRendered, doc);
  assert.equal(tbody.children.length, 1);
  assert.equal(tbody.children[0].children[1].textContent, '新玩家');
});

test('renderLeaderboard：空榜展示占位行', () => {
  const doc = createFakeDocument();
  const tbody = doc.createElement('tbody');
  renderLeaderboard(tbody, [], doc);
  assert.equal(tbody.children.length, 1);
  const tr = tbody.children[0];
  assert.equal(tr.children.length, 1);
  const td = tr.children[0];
  assert.equal(td.colSpan, 4);
  assert.equal(td.className, 'empty-row');
  assert.equal(td.textContent, '暂无成绩，快来挑战吧！');

  renderLeaderboard(tbody, null, doc);
  assert.equal(tbody.children.length, 1);
  assert.equal(tbody.children[0].children[0].textContent, '暂无成绩，快来挑战吧！');
});
