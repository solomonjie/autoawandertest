const NICKNAME_MAX_CODE_POINTS = 12;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const ROUND_STATUSES = ['in_progress', 'ended', 'interrupted'];

export function normalizeNickname(raw) {
  if (typeof raw !== 'string') return { ok: false };
  const trimmed = raw.trim();
  const length = Array.from(trimmed).length;
  if (length < 1 || length > NICKNAME_MAX_CODE_POINTS) return { ok: false };
  return { ok: true, value: trimmed };
}

export function isIsoUtcTimestamp(value) {
  if (typeof value !== 'string' || !ISO_UTC_RE.test(value)) return false;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return false;
  const canonical = new Date(parsed).toISOString();
  const withoutZone = value.slice(0, -1);
  const dotIndex = withoutZone.indexOf('.');
  const dateTimePart = dotIndex === -1 ? withoutZone : withoutZone.slice(0, dotIndex);
  const fraction = dotIndex === -1 ? '' : withoutZone.slice(dotIndex + 1);
  return dateTimePart === canonical.slice(0, 19) && fraction.padEnd(3, '0') === canonical.slice(20, 23);
}

export function parseScoreEvent(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
  const { seq, scoreAfter, occurredAt } = raw;
  if (!Number.isSafeInteger(seq) || seq < 1) return { ok: false };
  if (!Number.isSafeInteger(scoreAfter)) return { ok: false };
  if (!isIsoUtcTimestamp(occurredAt)) return { ok: false };
  return { ok: true, value: { seq, scoreAfter, occurredAt } };
}

export function parseFinishPayload(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
  const { finalScore, durationMs, pendingEvents } = raw;
  if (!Number.isSafeInteger(finalScore) || finalScore < 0) return { ok: false };
  if (!Number.isSafeInteger(durationMs)) return { ok: false };
  const events = [];
  if (pendingEvents !== undefined) {
    if (!Array.isArray(pendingEvents)) return { ok: false };
    for (const item of pendingEvents) {
      const parsed = parseScoreEvent(item);
      if (!parsed.ok) return { ok: false };
      events.push(parsed.value);
    }
  }
  return { ok: true, value: { finalScore, durationMs, pendingEvents: events } };
}

export function encodeCursor(round) {
  const payload = JSON.stringify({ s: round.startedAt, i: round.roundId });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

export function decodeCursor(cursor) {
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 512) return null;
  try {
    const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
    const data = JSON.parse(decoded);
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
    if (typeof data.s !== 'string' || typeof data.i !== 'string') return null;
    if (!isIsoUtcTimestamp(data.s) || data.i.length === 0 || data.i.length > 128) return null;
    return { startedAt: data.s, roundId: data.i };
  } catch {
    return null;
  }
}

export function parseListQuery(searchParams) {
  let status;
  if (searchParams.has('status')) {
    status = searchParams.get('status');
    if (!ROUND_STATUSES.includes(status)) return { ok: false };
  }
  let nickname;
  if (searchParams.has('nickname')) {
    nickname = (searchParams.get('nickname') ?? '').trim();
  }
  let limit = 20;
  if (searchParams.has('limit')) {
    const rawLimit = searchParams.get('limit');
    if (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit)) return { ok: false };
    limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return { ok: false };
  }
  let cursor = null;
  if (searchParams.has('cursor')) {
    cursor = decodeCursor(searchParams.get('cursor'));
    if (!cursor) return { ok: false };
  }
  return { ok: true, value: { status, nickname, limit, cursor } };
}
