export function formatAchievedAt(iso, locale = 'zh-CN') {
  if (typeof iso !== 'string' || iso === '') return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso ?? '';
  try {
    return date.toLocaleString(locale, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return date.toISOString();
  }
}

export function buildLeaderboardRows(items) {
  if (!Array.isArray(items) || items.length === 0) return [];
  return items.map((item) => ({
    rank: String(item.rank),
    nickname: String(item.nickname),
    highestScore: String(item.highestScore),
    achievedAt: formatAchievedAt(item.achievedAt),
  }));
}

export function renderLeaderboard(tbody, items, doc = globalThis.document) {
  while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
  const rows = buildLeaderboardRows(items);
  if (rows.length === 0) {
    const tr = doc.createElement('tr');
    const td = doc.createElement('td');
    td.colSpan = 4;
    td.className = 'empty-row';
    td.textContent = '暂无成绩，快来挑战吧！';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }
  const columns = ['rank', 'nickname', 'highestScore', 'achievedAt'];
  for (const row of rows) {
    const tr = doc.createElement('tr');
    for (const key of columns) {
      const td = doc.createElement('td');
      td.textContent = row[key];
      if (key === 'nickname') td.className = 'nickname-cell';
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
}
