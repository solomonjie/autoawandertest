import { createApiClient, sendAbortRequest } from './api-client.js';
import { DEFAULT_GAME_CONFIG } from './game-config.js';
import { GameEngine } from './game-engine.js';
import { createInputController } from './input.js';
import { renderLeaderboard } from './leaderboard-view.js';
import { generateRandomNickname, normalizeNickname } from './nickname.js';
import { Renderer } from './renderer.js';
import { ScoreReporter } from './score-reporter.js';

const api = createApiClient();

const elements = {
  entryPanel: document.getElementById('entry-panel'),
  gamePanel: document.getElementById('game-panel'),
  gameoverPanel: document.getElementById('gameover-panel'),
  nicknameInput: document.getElementById('nickname-input'),
  randomNicknameBtn: document.getElementById('random-nickname-btn'),
  nicknameError: document.getElementById('nickname-error'),
  startBtn: document.getElementById('start-btn'),
  startStatus: document.getElementById('start-status'),
  scoreDisplay: document.getElementById('score-display'),
  canvas: document.getElementById('game-canvas'),
  gameoverStatus: document.getElementById('gameover-status'),
  finalScoreDisplay: document.getElementById('final-score-display'),
  finalDurationDisplay: document.getElementById('final-duration-display'),
  restartBtn: document.getElementById('restart-btn'),
  leaderboardBody: document.getElementById('leaderboard-body'),
  leaderboardStatus: document.getElementById('leaderboard-status'),
  leaderboardRefreshBtn: document.getElementById('leaderboard-refresh-btn'),
};

const renderer = new Renderer(elements.canvas, DEFAULT_GAME_CONFIG);

const state = {
  phase: 'entry',
  nickname: '',
  round: null,
  rafId: null,
  lastFrameTs: 0,
  lastRenderedScore: -1,
  starting: false,
};

function showPhase(phase) {
  elements.entryPanel.hidden = phase !== 'entry';
  elements.gamePanel.hidden = phase !== 'playing';
  elements.gameoverPanel.hidden = phase !== 'gameover';
}

function setStartBusy(busy) {
  elements.startBtn.disabled = busy;
  elements.restartBtn.disabled = busy;
}

function showText(element, message) {
  element.textContent = message;
  element.hidden = false;
}

function hideText(element) {
  element.textContent = '';
  element.hidden = true;
}

function showNicknameError(message) {
  showText(elements.nicknameError, message);
}

async function beginRound(rawNickname) {
  if (state.starting) return;
  const normalized = normalizeNickname(rawNickname);
  if (!normalized.ok) {
    if (state.phase === 'entry') showNicknameError(normalized.error);
    return;
  }
  state.starting = true;
  setStartBusy(true);
  try {
    const created = await api.createRound(normalized.value);
    state.nickname = created.nickname;
    elements.nicknameInput.value = created.nickname;
    hideText(elements.startStatus);
    hideText(elements.gameoverStatus);
    startGame(created);
  } catch {
    const message = '开局失败，请检查网络后重试';
    if (state.phase === 'gameover') showText(elements.gameoverStatus, message);
    else showText(elements.startStatus, message);
  } finally {
    state.starting = false;
    setStartBusy(false);
  }
}

function startGame(created) {
  if (state.rafId !== null) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  const engine = new GameEngine({ config: DEFAULT_GAME_CONFIG });
  engine.start();
  const reporter = new ScoreReporter({
    roundId: created.roundId,
    postScore: (roundId, event) => api.postScore(roundId, event),
    finishRound: (roundId, payload) => api.finishRound(roundId, payload),
    sendAbort: (roundId) => sendAbortRequest(roundId),
  });
  const roundStartMono = performance.now();
  state.round = {
    roundId: created.roundId,
    reporter,
    engine,
    roundStartMono,
    durationMs: null,
  };
  state.phase = 'playing';
  state.lastFrameTs = performance.now();
  state.lastRenderedScore = -1;
  hideText(elements.nicknameError);
  hideText(elements.startStatus);
  hideText(elements.gameoverStatus);
  elements.scoreDisplay.textContent = '0';
  showPhase('playing');
  renderer.render(engine.getState());
  state.rafId = requestAnimationFrame(frame);
}

function frame(timestamp) {
  const round = state.round;
  if (!round || state.phase !== 'playing') return;
  const deltaMs = timestamp - state.lastFrameTs;
  state.lastFrameTs = timestamp;
  const result = round.engine.update(deltaMs);
  for (const event of result.events) {
    round.reporter.enqueue(event);
  }
  if (result.state.score !== state.lastRenderedScore) {
    state.lastRenderedScore = result.state.score;
    elements.scoreDisplay.textContent = String(result.state.score);
  }
  renderer.render(result.state);
  if (result.gameOver) {
    handleGameOver();
    return;
  }
  state.rafId = requestAnimationFrame(frame);
}

function handleGameOver() {
  const round = state.round;
  if (!round) return;
  state.rafId = null;
  state.phase = 'gameover';
  const durationMs = Math.max(0, Math.round(performance.now() - round.roundStartMono));
  round.durationMs = durationMs;
  const finalScore = round.engine.getState().score;
  const durationSeconds = Math.round(durationMs / 1000);
  elements.finalScoreDisplay.textContent = String(finalScore);
  elements.finalDurationDisplay.textContent = String(durationSeconds);
  hideText(elements.gameoverStatus);
  showPhase('gameover');
  const thisRound = round;
  round.reporter
    .finish({ finalScore, durationMs })
    .then((response) => {
      if (state.round !== thisRound) return;
      if (response && typeof response.finalScore === 'number') {
        elements.finalScoreDisplay.textContent = String(response.finalScore);
      }
      if (response && typeof response.durationSeconds === 'number') {
        elements.finalDurationDisplay.textContent = String(response.durationSeconds);
      }
      refreshLeaderboard();
    })
    .catch(() => {
      if (state.round !== thisRound) return;
      showText(elements.gameoverStatus, '成绩保存失败，请检查网络后重试（页面显示为本地成绩）');
      refreshLeaderboard();
    });
}

async function refreshLeaderboard() {
  try {
    const data = await api.getLeaderboard();
    renderLeaderboard(elements.leaderboardBody, data && Array.isArray(data.items) ? data.items : []);
    hideText(elements.leaderboardStatus);
  } catch {
    showText(elements.leaderboardStatus, '排行榜加载失败，请点击刷新重试');
  }
}

elements.startBtn.addEventListener('click', () => beginRound(elements.nicknameInput.value));
elements.restartBtn.addEventListener('click', () => {
  if (state.phase !== 'gameover') return;
  beginRound(state.nickname);
});
elements.randomNicknameBtn.addEventListener('click', () => {
  elements.nicknameInput.value = generateRandomNickname();
  hideText(elements.nicknameError);
});
elements.nicknameInput.addEventListener('input', () => hideText(elements.nicknameError));
elements.leaderboardRefreshBtn.addEventListener('click', () => refreshLeaderboard());

createInputController({
  target: window,
  isActive: () => state.phase === 'playing',
  onJump: () => {
    if (state.round) state.round.engine.jump();
  },
});

window.addEventListener('pagehide', () => {
  if (state.phase !== 'playing' || !state.round) return;
  state.round.reporter.abort();
});

window.__ebikeDebug = {
  getState() {
    const engineState = state.round ? state.round.engine.getState() : null;
    return {
      phase: state.phase,
      nickname: state.nickname,
      roundId: state.round ? state.round.roundId : null,
      score: engineState ? engineState.score : 0,
      running: engineState ? engineState.running : false,
      player: engineState ? engineState.player : null,
      geese: engineState ? engineState.geese : [],
      durationMs: state.round ? state.round.durationMs : null,
    };
  },
};

showPhase('entry');
refreshLeaderboard();
