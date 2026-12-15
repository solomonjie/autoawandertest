import { randomUUID } from 'node:crypto';
import { AppError } from './errors.js';
import { normalizeNickname, parseFinishPayload, parseScoreEvent } from './validators.js';

function finishResponse(round) {
  return {
    roundId: round.roundId,
    status: 'ended',
    finalScore: round.finalScore,
    durationSeconds: round.durationSeconds,
    startedAt: round.startedAt,
    endedAt: round.endedAt,
  };
}

export class RoundService {
  constructor({ repository, config, logger, clock = () => new Date() }) {
    this.repo = repository;
    this.config = config;
    this.logger = logger;
    this.clock = clock;
  }

  createRound(body) {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new AppError(400, 'INVALID_PAYLOAD', 'Request body must be a JSON object.');
    }
    const nickname = normalizeNickname(body.nickname);
    if (!nickname.ok) {
      throw new AppError(400, 'INVALID_NICKNAME', 'Nickname must be 1-12 characters after trimming.');
    }
    const now = this.clock().toISOString();
    const roundId = randomUUID();
    this.repo.transaction(() => {
      this.repo.insertRound({
        roundId,
        nickname: nickname.value,
        status: 'in_progress',
        startedAt: now,
        updatedAt: now,
      });
    });
    this.logger?.info({ event: 'round.created', roundId });
    return {
      roundId,
      nickname: nickname.value,
      status: 'in_progress',
      startedAt: now,
      score: 0,
    };
  }

  recordScore(roundId, body) {
    const parsed = parseScoreEvent(body);
    if (!parsed.ok) {
      throw new AppError(400, 'INVALID_PAYLOAD', 'Score payload is invalid.');
    }
    const { seq, scoreAfter, occurredAt } = parsed.value;
    return this.repo.transaction(() => {
      const round = this.repo.findRoundById(roundId);
      if (!round) throw new AppError(404, 'ROUND_NOT_FOUND', 'Round not found.');

      const existing = this.repo.findScoreEvent(roundId, seq);
      if (existing) {
        if (existing.scoreAfter === scoreAfter) {
          return {
            status: 200,
            body: {
              roundId,
              seq: existing.seq,
              scoreAfter: existing.scoreAfter,
              occurredAt: existing.occurredAt,
              recordedAt: existing.recordedAt,
            },
          };
        }
        throw new AppError(409, 'SEQ_CONFLICT', 'Score event seq already recorded with a different scoreAfter.');
      }

      if (round.status !== 'in_progress') {
        this.logger?.warn({ event: 'round.terminal.conflict', roundId, seq, status: round.status });
        throw new AppError(409, 'ROUND_TERMINAL', 'Round is already in a terminal state.');
      }
      if (scoreAfter !== seq) {
        throw new AppError(422, 'SCORE_MISMATCH', 'scoreAfter must equal seq.');
      }
      if (seq !== round.lastSeq + 1) {
        throw new AppError(409, 'SEQ_OUT_OF_ORDER', 'Score event seq must equal lastSeq + 1.');
      }

      const recordedAt = this.clock().toISOString();
      this.repo.insertScoreEvent({ roundId, seq, scoreAfter, occurredAt, recordedAt });
      this.logger?.info({ event: 'score.recorded', roundId, seq });
      return {
        status: 201,
        body: { roundId, seq, scoreAfter, occurredAt, recordedAt },
      };
    });
  }

  finishRound(roundId, body) {
    const parsed = parseFinishPayload(body);
    if (!parsed.ok) {
      throw new AppError(400, 'INVALID_PAYLOAD', 'Finish payload is invalid.');
    }
    const { finalScore, durationMs, pendingEvents } = parsed.value;
    if (durationMs < 0) {
      throw new AppError(422, 'DURATION_OUT_OF_RANGE', 'durationMs cannot be negative.');
    }
    return this.repo.transaction(() => {
      const round = this.repo.findRoundById(roundId);
      if (!round) throw new AppError(404, 'ROUND_NOT_FOUND', 'Round not found.');
      const nowDate = this.clock();
      const now = nowDate.toISOString();

      if (round.status === 'ended') {
        const durationSeconds = Math.round(durationMs / 1000);
        if (round.finalScore === finalScore && round.durationSeconds === durationSeconds) {
          this.logger?.info({ event: 'round.finish.idempotent', roundId });
          return { status: 200, body: finishResponse(round) };
        }
        throw new AppError(409, 'FINISH_CONFLICT', 'Round already ended with different finalScore or durationSeconds.');
      }
      if (round.status === 'interrupted') {
        this.logger?.warn({ event: 'round.terminal.conflict', roundId, status: round.status });
        throw new AppError(409, 'ROUND_TERMINAL', 'Round is already in a terminal state.');
      }

      let lastSeq = round.lastSeq;
      for (const event of pendingEvents) {
        const existing = this.repo.findScoreEvent(roundId, event.seq);
        if (existing) {
          if (existing.scoreAfter === event.scoreAfter) continue;
          throw new AppError(422, 'PENDING_EVENTS_INVALID', 'pendingEvents conflicts with recorded score events.');
        }
        if (event.seq !== lastSeq + 1 || event.scoreAfter !== event.seq) {
          throw new AppError(422, 'PENDING_EVENTS_INVALID', 'pendingEvents are not sequential or scoreAfter !== seq.');
        }
        this.repo.insertScoreEvent({
          roundId,
          seq: event.seq,
          scoreAfter: event.scoreAfter,
          occurredAt: event.occurredAt,
          recordedAt: now,
        });
        lastSeq = event.seq;
      }

      if (finalScore !== lastSeq) {
        throw new AppError(422, 'SCORE_MISMATCH', 'finalScore must equal the last recorded score seq.');
      }

      const elapsedMs = nowDate.getTime() - Date.parse(round.startedAt);
      const toleranceMs = this.config?.durationToleranceMs ?? 0;
      if (durationMs > elapsedMs + toleranceMs) {
        throw new AppError(422, 'DURATION_OUT_OF_RANGE', 'durationMs exceeds elapsed server time plus tolerance.');
      }

      const durationSeconds = Math.round(durationMs / 1000);
      const changed = this.repo.finishRound({
        roundId,
        endedAt: now,
        durationSeconds,
        finalScore,
        lastSeq,
        updatedAt: now,
      });
      if (changed !== 1) {
        throw new AppError(409, 'ROUND_TERMINAL', 'Round state changed concurrently.');
      }
      this.logger?.info({ event: 'round.ended', roundId, finalScore, durationSeconds });
      return {
        status: 200,
        body: finishResponse({
          roundId,
          finalScore,
          durationSeconds,
          startedAt: round.startedAt,
          endedAt: now,
        }),
      };
    });
  }

  abortRound(roundId) {
    return this.repo.transaction(() => {
      const round = this.repo.findRoundById(roundId);
      if (!round) throw new AppError(404, 'ROUND_NOT_FOUND', 'Round not found.');
      if (round.status === 'in_progress') {
        const now = this.clock().toISOString();
        this.repo.interruptRound({ roundId, endedAt: now, updatedAt: now });
        this.logger?.info({ event: 'round.interrupted', roundId });
      }
      return { status: 204 };
    });
  }
}
