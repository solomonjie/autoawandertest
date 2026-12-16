import { AppError } from './errors.js';
import { encodeCursor, parseListQuery } from './validators.js';

function serializeRound(round) {
  return {
    roundId: round.roundId,
    nickname: round.nickname,
    status: round.status,
    startedAt: round.startedAt,
    endedAt: round.endedAt,
    durationSeconds: round.durationSeconds,
    finalScore: round.finalScore,
    lastSeq: round.lastSeq,
  };
}

export class VerificationApi {
  constructor({ repository }) {
    this.repo = repository;
  }

  getRound(roundId) {
    const round = this.repo.findRoundById(roundId);
    if (!round) throw new AppError(404, 'ROUND_NOT_FOUND', 'Round not found.');
    const scoreEvents = this.repo.listScoreEvents(roundId);
    return {
      round: serializeRound(round),
      scoreEvents,
    };
  }

  listRounds(searchParams) {
    const parsed = parseListQuery(searchParams);
    if (!parsed.ok) throw new AppError(400, 'INVALID_QUERY', 'Query parameters are invalid.');
    const { status, nickname, limit, cursor } = parsed.value;
    const rows = this.repo.listRounds({ status, nickname, limit: limit + 1, cursor });
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const items = pageRows.map(serializeRound);
    let nextCursor = null;
    if (hasMore && items.length > 0) {
      const last = items[items.length - 1];
      nextCursor = encodeCursor(last);
    }
    return { items, nextCursor };
  }
}
