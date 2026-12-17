const DEFAULT_MAX_FINISH_ATTEMPTS = 6;

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryExhaustedError(attempts, cause) {
  const error = new Error(`finish failed after ${attempts} attempts`, { cause });
  error.code = 'FINISH_RETRY_EXHAUSTED';
  return error;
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
    maxFinishAttempts = DEFAULT_MAX_FINISH_ATTEMPTS,
  }) {
    this.roundId = roundId;
    this.postScore = postScore;
    this.finishRound = finishRound;
    this.sendAbort = sendAbort;
    this.sleep = sleep;
    this.minRetryDelayMs = minRetryDelayMs;
    this.maxRetryDelayMs = maxRetryDelayMs;
    this.maxFinishAttempts = maxFinishAttempts;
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

  /**
   * 结算上报（同一实例只发送一次，重复调用返回同一 Promise）。
   * 非 4xx 失败按退避重试，超过 maxFinishAttempts 后以 code=FINISH_RETRY_EXHAUSTED
   * reject（cause 为最后一次底层错误）；4xx 直接 reject。成功后停止上报。
   * @returns {Promise<object>}
   */
  finish({ finalScore, durationMs }) {
    if (!this.finishPromise) {
      this.finishRequest = { finalScore, durationMs };
      this.finishPromise = this.#runFinish();
    }
    return this.finishPromise;
  }

  async #runFinish() {
    let retryDelay = this.minRetryDelayMs;
    let attempts = 0;
    for (;;) {
      attempts += 1;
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
        // 服务器持续不可达时不能无限重试：超限即 reject，交由 UI 提示保存失败
        if (attempts >= this.maxFinishAttempts) {
          throw retryExhaustedError(attempts, error);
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
