export class ApiError extends Error {
  constructor(status, code, message) {
    super(message || code || `HTTP ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function sendAbortRequest(
  roundId,
  { navigatorRef = globalThis.navigator, fetchImpl = globalThis.fetch, baseUrl = '' } = {}
) {
  const url = `${baseUrl}/api/rounds/${encodeURIComponent(roundId)}/abort`;
  try {
    if (navigatorRef && typeof navigatorRef.sendBeacon === 'function') {
      if (navigatorRef.sendBeacon(url)) return 'beacon';
    }
  } catch {
    // sendBeacon 不可用或抛错时回退到 fetch keepalive
  }
  try {
    if (typeof fetchImpl === 'function') {
      Promise.resolve(fetchImpl(url, { method: 'POST', keepalive: true })).catch(() => {});
      return 'fetch';
    }
  } catch {
    // ignore
  }
  return 'none';
}

export function createApiClient({ fetchImpl = (...args) => globalThis.fetch(...args), baseUrl = '' } = {}) {
  async function request(path, options = {}) {
    const response = await fetchImpl(`${baseUrl}${path}`, options);
    const text = typeof response.text === 'function' ? await response.text() : '';
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    if (!response.ok) {
      const error = body && typeof body === 'object' ? body.error : null;
      throw new ApiError(response.status, error?.code || 'HTTP_ERROR', error?.message || `Request failed with status ${response.status}`);
    }
    return body;
  }

  const jsonHeaders = { 'Content-Type': 'application/json' };

  return {
    createRound(nickname) {
      return request('/api/rounds', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ nickname }),
      });
    },
    postScore(roundId, event) {
      return request(`/api/rounds/${encodeURIComponent(roundId)}/scores`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify(event),
      });
    },
    finishRound(roundId, payload) {
      return request(`/api/rounds/${encodeURIComponent(roundId)}/finish`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify(payload),
      });
    },
    getLeaderboard() {
      return request('/api/leaderboard');
    },
    abortRound(roundId) {
      return sendAbortRequest(roundId, { fetchImpl, baseUrl });
    },
  };
}
