function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class ScoreReporter {
  constructor({
    roundId,
    postScore,
    finishRound,
    sendAbort,
    sleep = defaultSleep,
    minRetryDelayMs = 200,
    maxRetryDelayMs = 2000,
  }) {
    this.roundId = roundId;
    this.postScore = postScore;
    this.finishRound = finishRound;
    this.sendAbort = sendAbort;
    this.sleep = sleep;
    this.minRetryDelayMs = minRetryDelayMs;
    this.maxRetryDelayMs = maxRetryDelayMs;
    this.outbox = [];
    this.draining = false;
    this.stopped = false;
    this.abortDispatched = false;
  }

  enqueue(event) {
    if (this.stopped) return;
    this.outbox.push({ seq: event.seq, scoreAfter: event.scoreAfter, occurredAt: event.occurredAt });
    this.#drain();
  }

  getPendingEvents() {
    return this.outbox.map((event) => ({ ...event }));
  }

  async #drain() {
    if (this.draining || this.stopped || this.outbox.length === 0) return;
    this.draining = true;
    let retryDelay = this.minRetryDelayMs;
    try {
      while (!this.stopped && this.outbox.length > 0) {
        const head = this.outbox[0];
        try {
          await this.postScore(this.roundId, { ...head });
        } catch (error) {
          const status = error?.status;
          if (status === 409 && error?.code === 'ROUND_TERMINAL') {
            this.stopped = true;
            this.outbox = [];
            break;
          }
          if (typeof status === 'number' && status >= 400 && status < 500) {
            this.outbox.shift();
            retryDelay = this.minRetryDelayMs;
            continue;
          }
          await this.sleep(retryDelay);
          retryDelay = Math.min(this.maxRetryDelayMs, retryDelay * 2);
          continue;
        }
        if (this.stopped) break;
        if (this.outbox[0] === head) this.outbox.shift();
        retryDelay = this.minRetryDelayMs;
      }
    } finally {
      this.draining = false;
    }
  }

  finish({ finalScore, durationMs }) {
    if (!this.finishPromise) {
      this.finishRequest = { finalScore, durationMs };
      this.finishPromise = this.#runFinish();
    }
    return this.finishPromise;
  }

  async #runFinish() {
    let retryDelay = this.minRetryDelayMs;
    for (;;) {
      const payload = {
        finalScore: this.finishRequest.finalScore,
        durationMs: this.finishRequest.durationMs,
        pendingEvents: this.getPendingEvents(),
      };
      try {
        const response = await this.finishRound(this.roundId, payload);
        this.stopped = true;
        this.outbox = [];
        return response;
      } catch (error) {
        const status = error?.status;
        if (typeof status === 'number' && status >= 400 && status < 500) {
          throw error;
        }
        await this.sleep(retryDelay);
        retryDelay = Math.min(this.maxRetryDelayMs, retryDelay * 2);
      }
    }
  }

  abort(options = {}) {
    if (this.abortDispatched) return 'skipped';
    this.abortDispatched = true;
    return this.sendAbort(this.roundId, options);
  }
}
